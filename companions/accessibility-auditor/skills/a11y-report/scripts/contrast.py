#!/usr/bin/env python3
"""计算两种颜色的 WCAG 对比度，并判断是否达到 WCAG 2.1 的对比度要求。

用法：
  python3 contrast.py 前景色 背景色 [前景色 背景色 ...]
  python3 contrast.py "#767676" "#FFFFFF"
  python3 contrast.py "rgb(255,255,255)" "#09f" --json

颜色支持 #RGB、#RRGGBB、#RRGGBBAA（前景带透明度时先与背景混合）以及 rgb()/rgba()。
"""

import argparse
import json
import re
import sys

THRESHOLDS = [
    ("1.4.3 正文文字（AA）", 4.5),
    ("1.4.3 大字号文字（AA）", 3.0),
    ("1.4.11 图标与控件边界（AA）", 3.0),
    ("1.4.6 正文文字（AAA）", 7.0),
    ("1.4.6 大字号文字（AAA）", 4.5),
]


def parse_color(text):
    value = text.strip().lower()
    if value.startswith("#"):
        digits = value[1:]
        if len(digits) in (3, 4):
            digits = "".join(ch * 2 for ch in digits)
        if len(digits) not in (6, 8) or not re.fullmatch(r"[0-9a-f]+", digits):
            raise ValueError(f"无法识别的颜色：{text}")
        channels = [int(digits[i:i + 2], 16) for i in range(0, len(digits), 2)]
        alpha = channels[3] / 255 if len(channels) == 4 else 1.0
        return channels[0], channels[1], channels[2], alpha
    match = re.fullmatch(r"rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+%?)\s*)?\)", value)
    if not match:
        raise ValueError(f"无法识别的颜色：{text}")
    red, green, blue = (float(match.group(i)) for i in (1, 2, 3))
    if any(channel < 0 or channel > 255 for channel in (red, green, blue)):
        raise ValueError(f"颜色通道超出 0 到 255：{text}")
    alpha_text = match.group(4)
    if alpha_text is None:
        alpha = 1.0
    elif alpha_text.endswith("%"):
        alpha = float(alpha_text[:-1]) / 100
    else:
        alpha = float(alpha_text)
    return red, green, blue, max(0.0, min(1.0, alpha))


def blend(foreground, background):
    red, green, blue, alpha = foreground
    back_red, back_green, back_blue, _ = background
    return (
        red * alpha + back_red * (1 - alpha),
        green * alpha + back_green * (1 - alpha),
        blue * alpha + back_blue * (1 - alpha),
    )


def linear(channel):
    value = channel / 255
    return value / 12.92 if value <= 0.04045 else ((value + 0.055) / 1.055) ** 2.4


def luminance(rgb):
    red, green, blue = (linear(channel) for channel in rgb)
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue


def contrast(foreground_text, background_text):
    background = parse_color(background_text)
    if background[3] < 1:
        raise ValueError(f"背景色需要不透明：{background_text}")
    foreground = blend(parse_color(foreground_text), background)
    lighter, darker = sorted((luminance(foreground), luminance(background[:3])), reverse=True)
    ratio = (lighter + 0.05) / (darker + 0.05)
    return {
        "foreground": foreground_text,
        "background": background_text,
        "ratio": round(ratio, 2),
        "checks": [{"criterion": name, "required": need, "pass": ratio >= need} for name, need in THRESHOLDS],
    }


def main():
    parser = argparse.ArgumentParser(description="计算 WCAG 对比度")
    parser.add_argument("colors", nargs="+", help="成对给出：前景色 背景色")
    parser.add_argument("--json", action="store_true", help="以 JSON 输出")
    args = parser.parse_args()
    if len(args.colors) % 2:
        parser.error("颜色需要成对给出：前景色 背景色")
    try:
        results = [contrast(args.colors[i], args.colors[i + 1]) for i in range(0, len(args.colors), 2)]
    except ValueError as error:
        print(error, file=sys.stderr)
        return 2
    if args.json:
        print(json.dumps(results, ensure_ascii=False, indent=2))
        return 0
    for result in results:
        print(f"{result['foreground']} 在 {result['background']} 上：对比度 {result['ratio']}:1")
        for check in result["checks"]:
            mark = "通过" if check["pass"] else "不通过"
            print(f"  {check['criterion']}，要求 {check['required']}:1 —— {mark}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

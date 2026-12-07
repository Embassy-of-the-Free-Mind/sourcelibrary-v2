"""Japanese era-name (年号) and period strings -> CE years, for NIJL Kokusho year fields (#1310).

PRIOR ART: none — searched scripts/ and src/lib for a nengo table (git grep 元禄, 寛永); none exists.

year = era start (Gregorian year in which the era began) + n - 1. Precise to about +-1 year
(the lunar year and the era change rarely fall on 1 January), which is enough for a
1400-1700 frame boundary. Both courts of the Nanbokucho are listed.
"""
import re

ERAS = """大化645 白雉650 朱鳥686 大宝701 慶雲704 和銅708 霊亀715 養老717 神亀724 天平729 天平感宝749
天平勝宝749 天平宝字757 天平神護765 神護景雲767 宝亀770 天応781 延暦782 大同806 弘仁810 天長824 承和834
嘉祥848 仁寿851 斉衡854 天安857 貞観859 元慶877 仁和885 寛平889 昌泰898 延喜901 延長923 承平931 天慶938
天暦947 天徳957 応和961 康保964 安和968 天禄970 天延973 貞元976 天元978 永観983 寛和985 永延987 永祚989
正暦990 長徳995 長保999 寛弘1004 長和1012 寛仁1017 治安1021 万寿1024 長元1028 長暦1037 長久1040 寛徳1044
永承1046 天喜1053 康平1058 治暦1065 延久1069 承保1074 承暦1077 永保1081 応徳1084 寛治1087 嘉保1094 永長1096
承徳1097 康和1099 長治1104 嘉承1106 天仁1108 天永1110 永久1113 元永1118 保安1120 天治1124 大治1126 天承1131
長承1132 保延1135 永治1141 康治1142 天養1144 久安1145 仁平1151 久寿1154 保元1156 平治1159 永暦1160 応保1161
長寛1163 永万1165 仁安1166 嘉応1169 承安1171 安元1175 治承1177 養和1181 寿永1182 元暦1184 文治1185 建久1190
正治1199 建仁1201 元久1204 建永1206 承元1207 建暦1211 建保1213 承久1219 貞応1222 元仁1224 嘉禄1225 安貞1227
寛喜1229 貞永1232 天福1233 文暦1234 嘉禎1235 暦仁1238 延応1239 仁治1240 寛元1243 宝治1247 建長1249 康元1256
正嘉1257 正元1259 文応1260 弘長1261 文永1264 建治1275 弘安1278 正応1288 永仁1293 正安1299 乾元1302 嘉元1303
徳治1306 延慶1308 応長1311 正和1312 文保1317 元応1319 元亨1321 正中1324 嘉暦1326 元徳1329 元弘1331 正慶1332
建武1334 延元1336 興国1340 正平1346 建徳1370 文中1372 天授1375 弘和1381 元中1384 暦応1338 康永1342 貞和1345
観応1350 文和1352 延文1356 康安1361 貞治1362 応安1368 永和1375 康暦1379 永徳1381 至徳1384 嘉慶1387 康応1389
明徳1390 応永1394 正長1428 永享1429 嘉吉1441 文安1444 宝徳1449 享徳1452 康正1455 長禄1457 寛正1460 文正1466
応仁1467 文明1469 長享1487 延徳1489 明応1492 文亀1501 永正1504 大永1521 享禄1528 天文1532 弘治1555 永禄1558
元亀1570 天正1573 文禄1592 慶長1596 元和1615 寛永1624 正保1644 慶安1648 承応1652 明暦1655 万治1658 寛文1661
延宝1673 天和1681 貞享1684 元禄1688 宝永1704 正徳1711 享保1716 元文1736 寛保1741 延享1744 寛延1748 宝暦1751
明和1764 安永1772 天明1781 寛政1789 享和1801 文化1804 文政1818 天保1830 弘化1844 嘉永1848 安政1854 万延1860
文久1861 元治1864 慶応1865 明治1868 大正1912 昭和1926 平成1989 令和2019"""
ERA = {m.group(1): int(m.group(2)) for m in re.finditer(r"(\D+?)(\d+)", ERAS.replace("\n", " ").replace(" ", ""))}
ERA_RE = re.compile("(" + "|".join(sorted(ERA, key=len, reverse=True)) + ")")

PERIODS = {"奈良": (710, 794), "平安": (794, 1185), "鎌倉": (1185, 1333), "南北朝": (1336, 1392),
           "室町": (1336, 1573), "安土桃山": (1573, 1603), "桃山": (1573, 1603), "江戸": (1603, 1868)}
SUB = {"初期": (0, 1 / 3), "前期": (0, 1 / 3), "中期": (1 / 3, 2 / 3), "後期": (2 / 3, 1), "末期": (2 / 3, 1)}
PERIOD_RE = re.compile("(" + "|".join(sorted(PERIODS, key=len, reverse=True)) + ")(時代|初期|前期|中期|後期|末期)?")

DIG = {c: i for i, c in enumerate("〇一二三四五六七八九")}
DIG.update({c: i for i, c in enumerate("０１２３４５６７８９")})
DIG.update({c: i for i, c in enumerate("0123456789")})
NUM_RE = re.compile(r"^(元|[〇一二三四五六七八九十０-９0-9]+)")
BASIS = [("刊", "printed"), ("写", "copied"), ("成", "composed"), ("序", "preface"), ("跋", "colophon"),
         ("撰", "composed"), ("著", "composed"), ("奥書", "colophon"), ("識", "colophon"), ("演", "performed")]


def numeral(s):
    if s == "元":
        return 1
    if "十" in s:
        a, _, b = s.partition("十")
        return (DIG.get(a, 1) if a else 1) * 10 + (DIG.get(b[:1], 0) if b else 0)
    v = 0
    for c in s:
        if c not in DIG:
            return None
        v = v * 10 + DIG[c]
    return v


def parse_year(s):
    """-> dict(kind=year|era|period|none, ce, lo, hi, basis)."""
    out = {"kind": "none", "ce": None, "lo": None, "hi": None, "basis": None}
    if not s:
        return out
    for k, v in BASIS:
        if k in s:
            out["basis"] = v
            break
    m = ERA_RE.search(s)
    if m:
        start = ERA[m.group(1)]
        rest = s[m.end():]
        n = NUM_RE.match(rest)
        if n and numeral(n.group(1)) is not None and 0 < numeral(n.group(1)) < 70:
            y = start + numeral(n.group(1)) - 1
            return {**out, "kind": "year", "ce": y, "lo": y, "hi": y}
        # era without a year ("元禄頃"): span to the next era start, capped at 20 years
        nxt = min([v for v in ERA.values() if v > start] or [start + 20])
        return {**out, "kind": "era", "ce": None, "lo": start, "hi": min(nxt - 1, start + 20)}
    m = PERIOD_RE.search(s)
    if m:
        lo, hi = PERIODS[m.group(1)]
        if m.group(2) in SUB:
            a, b = SUB[m.group(2)]
            lo, hi = round(lo + (hi - lo) * a), round(lo + (hi - lo) * b)
        return {**out, "kind": "period", "lo": lo, "hi": hi}
    return out


if __name__ == "__main__":
    for t in ["元禄七刊", "明治二〇", "保安四", "元禄十四刊", "江戸末期", "文化頃", "天平勝宝三写", "室町時代", "寛永以前成、文化", "道光"]:
        print(t, parse_year(t))

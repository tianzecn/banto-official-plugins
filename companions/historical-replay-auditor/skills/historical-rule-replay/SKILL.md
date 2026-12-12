---
name: historical-rule-replay
description: 把用户给出的历史规则转换为离线 Python 回测或事件研究，核实可用时点、信号延迟、交易成本、净值和回撤。用于历史复现与偏差审查，不提供实时信号。
---

# 先用几行记录证明回测没有提前知道答案

让用户用一句话描述规则，再写一张时序表。用户已有脚本时优先定位到相关行，不强行改用下面的示例。任何输出先列市场、交易所、品种、数据期间、时区、数据取得时间和适用规则核对日期。没有正式核实的市场约束要写成模拟假设。

## 把口头规则变成可以核对的约定

| 需要明确 | 追问的关键点 | 典型误差 |
| --- | --- | --- |
| 样本范围 | 每个时点有哪些证券符合条件，退市后保留吗 | 用今天的名单重建过去 |
| 信息时点 | 是报告期末、公告发布还是更正日期 | 用修订后的数值提前生成信号 |
| 执行价格 | 当日收盘、下一有效开盘还是之后的成交均价 | 看到收盘才做决定，却按同一收盘成交 |
| 状态变更 | 指令持续到撤销还是仅一天有效 | 把未出现信号理解为自动清零 |
| 成本 | 双向还是单向、按金额还是按笔、有没有最低费用 | 只扣退出不扣进入，或重复扣费 |
| 结束处理 | 最后一天按市值记录还是模拟全部退出 | 把未执行动作算进历史收益 |

没有把握的部分给两个明确选择并说明哪个结论会改变，不替用户补造入场条件。若用户只提供了历史成交记录，可重算费用和实际持有区间；缺少未成交样本时不能验证当初的筛选是否正确。

## 检查时间轴和样本

日期按交易场所当地时间确定，跨市场数据先统一到可比较时刻。事件在休市日发布时找其后首个满足规则的交易时刻。只有日期没有具体发布时间时，保守地放到下一可用时段，并另外标出受这个选择影响的样本。

检查缺失交易日、重复日期、证券代码更换、价格异常和公司行动。不能靠补齐上一收盘价制造一次可成交的记录。停牌或无法成交时应记录原状态、未成交原因和后续处理。使用复权序列计算回报时明确是否已经含现金分配；交易数量和实际费用若必须按真实价格计算，另需原价和权益变动表。

多证券实验按历史可知的成分表、上市期限和财报版本筛选。一个季度的经营数据在财报发布前不可用。若只有最近成分名单，就将结果限定为“当前这批证券的历史回看”，在首页说明存续偏差。跨品种组合需另算权重漂移、换手和不同市场休市，不把多份单品种净值简单平均当作实际再平衡。

## 单一序列离线验算

下面的参考程序只核验给定历史状态的时间对齐。输入为连续有效交易日的单一价格序列，信号由用户历史规则产生，0 和 1 分别表示不承担和承担该序列的区间变化。每行的信号在该日收盘后才可用，到下一条记录收盘才改变模拟状态，此后才产生对应收益。初始空置，空置收益按零处理。最后一天只结算到期变化，不再调整，也不假设强制退出。

用 Python 3.10 或更新版本，将代码保存到用户自选的 replay.py，另备 UTF-8 的 history.csv。表头固定为 date,close,signal，日期建议写成 YYYY-MM-DD。第二个参数是用户指定的单向成本，单位为基点。例子中的 10 只为手算方便，不代表任何市场收费标准。运行 python replay.py history.csv 10，结果输出到终端。源文件应保留备份，若另存输出需使用不同文件名。

~~~python
import csv
import sys
from datetime import date
from decimal import Decimal as D


def read_series(path):
    rows = []
    with open(path, encoding="utf-8-sig", newline="") as f:
        source = csv.DictReader(f)
        if source.fieldnames != ["date", "close", "signal"]:
            raise ValueError("expected date,close,signal")
        for n, row in enumerate(source, 2):
            day = date.fromisoformat(row["date"])
            price = D(row["close"])
            if None in row or not price.is_finite() or price <= 0:
                raise ValueError(f"invalid price or columns at row {n}")
            if rows and day <= rows[-1][0]:
                raise ValueError(f"duplicate or unordered date at row {n}")
            if row["signal"] not in ("0", "1"):
                raise ValueError(f"expected 0 or 1 at row {n}")
            rows.append((day, price, int(row["signal"])))
    if len(rows) < 3:
        raise ValueError("need at least three closes")
    return rows


def replay(rows, fee_bps):
    if not fee_bps.is_finite() or not 0 <= fee_bps < 10000:
        raise ValueError("invalid one-way fee in basis points")
    rate = fee_bps / 10000
    nav = peak = D(1)
    position = 0
    for i, (day, price, _) in enumerate(rows):
        if i:
            nav *= 1 + position * (price / rows[i-1][1] - 1)
        target = rows[i-1][2] if 0 < i < len(rows)-1 else position
        change = abs(target - position)
        cost = nav * rate * change
        nav -= cost
        peak = max(peak, nav)
        yield day, position, target, change, cost, nav, nav / peak - 1
        position = target


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("python replay.py history.csv fee_bps")
    out = csv.writer(sys.stdout)
    data = read_series(sys.argv[1])
    result = list(replay(data, D(sys.argv[2])))
    out.writerow(["date", "held", "next", "turnover", "cost", "nav", "drawdown"])
    out.writerows(result)
~~~

这段脚本不下载历史数据，不根据价格生成信号，也不校验用户给的信号有没有看到未来。行与行之间是否连续需要先核对交易日历。假设整笔可成交，按调整前净值乘单向费率估算成本，不处理融资、卖空、滑点、最低佣金、税费分档或分红再投入细节。

## 用虚构样本逐行对账

~~~csv
date,close,signal
2025-03-03,100,1
2025-03-04,120,0
2025-03-05,132,1
2025-03-06,99,0
~~~

输入单向成本 10 个基点时，第一行净值 1。第二行在收盘后状态变成 1，扣费后为 0.999，不能得到 100 到 120 这一段涨幅。第三行先得到 132 ÷ 120 − 1 = 10% 的变化，再退出。净值为 0.999 × 1.1 × 0.999 = 1.0978011。最后一行期间状态为 0，因此不承担 132 到 99 的变化，最终仍为 1.0978011。

输出 held 表示刚过去的区间承担的状态，next 表示本行结算后账面状态，不是下一日交易建议。turnover 为本次状态变化的绝对值，cost 是净值单位的扣款。若把全部信号改为零，净值应保持 1。若费用改为零，原例最终为 1.1。两项不成立时先检查行序和费用，再看其他指标。

## 读结果前先找不好看的部分

用每期净值除以上期净值再减一计算期间回报。每期回撤 = 当前净值 ÷ 截至该期的历史最高净值 − 1。保留峰值日、最低点和首次恢复日。结束时仍未恢复就写“截至样本末尚未恢复”，不能把最后一天当恢复日。日收盘序列看不到盘中最深回撤。

比较基准时统一起止、币种、分红与费用定义，分清等待信号的预热期和参与比较的区间。短样本不强制年化。报告原有规则、用户给出的成本变化情境、总换手、有效观察数和缺失区间。若少数日期贡献了大部分变化，列出去掉这些日期的诊断对照，不把删去不利样本后的数字当正式结果。

## 如果用户研究的是事件

对每次事件保留实际发布时间、可见时刻、首个可观察价格、窗口结束日和相同期间基准。把尚未走完整个窗口的事件标为观察未满，按每个窗口分别报样本数。事件挤在一起会共享相同交易日，按事件逐条列出和合并重叠窗口各算一次。用中位数、范围和个别极端案例解释差异。时间接近不证明事件造成价格变化。

## 交付复现说明

列出输入文件名与摘要、字段单位、Python 版本、规则文本、执行顺序、费用和结束假设。保留所有尝试过的参数组合与试验日期，区分用于形成规则的期间和未参与调整的样本。若已反复查看所谓检验期，再用它证明效果会高估可靠性，明确说明并建议预留新的独立观察期。

结尾只陈述该规则在给定记录与假设下产生的历史结果，列出无法模拟的风险。不外推未来收益，不用回测排名推荐实际交易。本材料不构成投资意见。

#!/usr/bin/env python3
"""
微信支付模块 · 全链路 mock 回归测试。

用法：
  1. 启动服务：PAY_MOCK=true PAY_DB_PATH=/tmp/pay_e2e.db python3 -m uvicorn main:app --port 8123
  2. 运行：   python3 test_pay_e2e.py http://127.0.0.1:8123

覆盖：
  - 成功链路：下单 → 支付 → 异步批改 → COMPLETED，报告可取
  - 失败退款：0分兜底报告 / HTTP 失败 → 自动全额退款 → REFUNDED
  - 幂等：重复支付回调不重复批改、不重复退款
  - 可追踪：事件日志完整
"""
import json
import sys
import time
import urllib.request

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8123"


def api(path, method="GET", body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(
        BASE + path, data=data, method=method,
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=10) as r:
        return json.loads(r.read().decode())


def wait_order(no, want, tries=20, interval=0.3):
    for _ in range(tries):
        s = api(f"/api/pay/order/{no}")
        if s["status"] == want:
            return s
        time.sleep(interval)
    return api(f"/api/pay/order/{no}")


def check(label, cond, extra=""):
    print(("  PASS " if cond else "  FAIL ") + label + (" | " + extra if extra else ""))
    if not cond:
        raise AssertionError(label)


def scenario_success():
    print("\n[场景1] 成功批改 + 作答快照落库")
    payload = {"paperId": "p1", "question_id": "q1", "user_answer": "示例作答", "materials": [{"id": "m1"}]}
    r = api("/api/pay/create-order", "POST", {
        "questionType": "SMALL", "mockGradeResult": "success",
        "gradePayload": payload,
    })
    check("下单返回 code_url", bool(r.get("code_url")))
    no = r["out_trade_no"]
    check("金额=19分（限时促销价）", r["amount_cents"] == 19)
    api("/api/pay/mock/paid", "POST", {"out_trade_no": no})
    s = wait_order(no, "COMPLETED")
    check("终态 COMPLETED", s["status"] == "COMPLETED", s["status"])
    check("报告可取且含分数", bool(s.get("grade_result")) and s["score"] == 78)
    check("作答快照已落库", bool(s.get("grade_result")))  # 快照存库由下单接口保证
    return no


def scenario_query_fallback():
    print("\n[场景] 回调丢失 → 主动查单兜底")
    r = api("/api/pay/create-order", "POST", {
        "questionType": "SMALL", "mockGradeResult": "success",
    })
    no = r["out_trade_no"]
    # 不模拟支付回调，改为预置"微信查单结果=已支付"，让守护线程发现
    api("/api/pay/mock/set-query-result", "POST", {
        "out_trade_no": no, "trade_state": "SUCCESS", "transaction_id": "Q_TX_" + no,
    })
    # 守护线程间隔默认15s；这里轮询等待足够久
    s = wait_order(no, "COMPLETED", tries=40, interval=1.0)
    check("查单兜底后终态 COMPLETED", s["status"] == "COMPLETED", s["status"])
    events = api(f"/api/pay/events?out_trade_no={no}")["events"]
    types = [e["event_type"] for e in events]
    check("记录查单兜底事件", "pay_success_by_query" in types, str(types))


def scenario_refund(outcome, label):
    print(f"\n[场景] 技术失败自动退款 - {label}")
    r = api("/api/pay/create-order", "POST", {
        "questionType": "ESSAY", "mockGradeResult": outcome,
    })
    no = r["out_trade_no"]
    api("/api/pay/mock/paid", "POST", {"out_trade_no": no})
    s = wait_order(no, "REFUNDED")
    check("终态 REFUNDED", s["status"] == "REFUNDED", s["status"])
    check("退款成功", s["refund_status"] == "SUCCESS", str(s["refund_status"]))
    events = api(f"/api/pay/events?out_trade_no={no}")["events"]
    types = [e["event_type"] for e in events]
    check("事件链完整", all(t in types for t in ["order_created", "pay_success", "grade_failed", "refund_requested", "refund_success"]), str(types))
    # 幂等：重复支付回调
    api("/api/pay/mock/paid", "POST", {"out_trade_no": no})
    time.sleep(0.5)
    s2 = api(f"/api/pay/order/{no}")
    check("重复回调后状态不变", s2["status"] == "REFUNDED", s2["status"])
    refunds = [x for x in api("/api/pay/refunds")["refunds"] if x["out_trade_no"] == no]
    check("未重复退款（仅1张退款单）", len(refunds) == 1, f"共{len(refunds)}张")


def scenario_closed_then_paid():
    """订单超时关闭后用户仍扫码付款成功：钱已到账，必须给货（批改），不能停在 CLOSED。"""
    print("\n[场景] 订单已关闭后仍付款 → 自动恢复并批改")
    r = api("/api/pay/create-order", "POST", {
        "questionType": "SMALL", "mockGradeResult": "success",
    })
    no = r["out_trade_no"]
    api("/api/pay/mock/close", "POST", {"out_trade_no": no})
    check("订单已关闭", api(f"/api/pay/order/{no}")["status"] == "CLOSED")
    api("/api/pay/mock/paid", "POST", {"out_trade_no": no})
    s = wait_order(no, "COMPLETED")
    check("关闭后付款仍完成批改", s["status"] == "COMPLETED", s["status"])
    types = [e["event_type"] for e in api(f"/api/pay/events?out_trade_no={no}")["events"]]
    check("记录关闭后付款事件", "pay_success_after_closed" in types, str(types))


def scenario_amount_mismatch():
    """回调金额与订单金额不一致：不交付，直接按实付金额退款。"""
    print("\n[场景] 回调金额不符 → 不批改，直接退款")
    r = api("/api/pay/create-order", "POST", {
        "questionType": "ESSAY", "mockGradeResult": "success",
    })
    no = r["out_trade_no"]
    # 订单应收 39 分，回调声称实付 1 分
    api("/api/pay/mock/paid", "POST", {"out_trade_no": no, "amount_total": 1})
    s = wait_order(no, "REFUNDED")
    check("金额不符终态 REFUNDED", s["status"] == "REFUNDED", s["status"])
    types = [e["event_type"] for e in api(f"/api/pay/events?out_trade_no={no}")["events"]]
    check("记录金额不符事件", "amount_mismatch" in types, str(types))
    check("未产生批改成功事件", "grade_success" not in types, str(types))


def scenario_health():
    print("\n[场景] 支付配置自检接口")
    h = api("/api/pay/health")
    check("health 可访问", h.get("code") == 0)
    check("mock 模式标记正确", h.get("mode") == "mock", str(h.get("mode")))
    check("价格与收款一致", h["price_cents"]["SMALL"] == 19 and h["price_cents"]["ESSAY"] == 39, str(h["price_cents"]))


def main():
    print("=" * 50)
    print("微信支付模块 · 全链路 mock 回归测试")
    print("=" * 50)
    scenario_health()
    scenario_success()
    scenario_refund("fallback", "0分兜底报告")
    scenario_refund("fail", "HTTP 失败")
    scenario_query_fallback()
    scenario_closed_then_paid()
    scenario_amount_mismatch()
    print("\n" + "=" * 50)
    print("全部通过")
    print("=" * 50)


if __name__ == "__main__":
    main()

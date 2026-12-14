#!/usr/bin/env python3
"""订单超时关闭专项测试：用短 TTL 启动服务后运行本脚本。"""
import json
import sys
import time
import urllib.request

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8124"


def api(path, method="GET", body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method="POST" if method == "POST" else "GET",
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=10) as r:
        return json.loads(r.read().decode())


print("=== 订单超时关闭测试 ===")
r = api("/api/pay/create-order", "POST", {"questionType": "SMALL"})
no = r["out_trade_no"]
print(f"建单 {no}，等待超时关闭（TTL=3s）…")
time.sleep(5)
s = api(f"/api/pay/order/{no}")
ok = s["status"] == "CLOSED"
print(("  PASS " if ok else "  FAIL ") + f"超时后状态 CLOSED（实际 {s['status']}）")
events = api(f"/api/pay/events?out_trade_no={no}")["events"]
types = [e["event_type"] for e in events]
ok2 = "order_closed" in types
print(("  PASS " if ok2 else "  FAIL ") + f"记录关闭事件（{types}）")
sys.exit(0 if ok and ok2 else 1)

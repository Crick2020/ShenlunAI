"""
支付路由：下单 / 回调 / 状态查询 / 异步批改与自动退款。

设计要点（对齐 PRD）：
- 下单 POST /api/pay/create-order：建单 + Native 下单，返回 code_url。
- 回调 POST /api/pay/notify：支付成功 + 退款结果共用；验签、幂等、状态机；先应答。
- 查询 GET /api/pay/order/{no}：前端轮询支付/批改状态。
- 异步批改在后台线程执行，不在回调里同步等待（C2：批改最长 180s vs 回调限时）。
- 技术失败（超时/4xx/5xx/0分兜底报告）→ 自动全额退款；mock 模式用订单字段控制结果。

mock 测试入口：
- POST /api/pay/mock/paid   {out_trade_no}  模拟支付成功回调
- POST /api/pay/mock/refund {out_trade_no}  模拟退款结果回调
"""

import hmac
import json
import os
import threading
import time
from typing import Any, Dict, Optional

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

import pay_db
import wxpay

router = APIRouter()

# mock 模式下异步批改的延时（秒），便于观察状态流转；真实模式不延时
_MOCK_GRADE_DELAY = 1.0


def _resp_ok(msg: str = "success") -> Dict[str, Any]:
    return {"code": 0, "message": msg}


def _require_admin(request: Request) -> Optional[JSONResponse]:
    """运维接口鉴权：校验环境变量 PAY_ADMIN_TOKEN。

    支持两种传法：请求头 X-Admin-Token，或查询参数 ?token=。
    未配置 PAY_ADMIN_TOKEN 时一律拒绝（安全默认：运维接口默认关闭）。
    通过校验返回 None。
    """
    expected = (os.getenv("PAY_ADMIN_TOKEN") or "").strip()
    if not expected:
        return JSONResponse(
            {"code": 1, "message": "运维接口未启用：请在服务端配置环境变量 PAY_ADMIN_TOKEN"},
            status_code=403,
        )
    got = request.headers.get("x-admin-token") or request.query_params.get("token") or ""
    if not got or not hmac.compare_digest(got, expected):
        return JSONResponse({"code": 1, "message": "无权限：令牌不正确"}, status_code=403)
    return None


# ── 待支付订单守护：主动查单兜底 + 超时关闭 ────────────────────────────────────
def _watch_pending_order(out_trade_no: str):
    """下单后守护：
    1) 定期主动查单，发现已支付但回调丢失时补走支付成功流程（幂等）；
    2) 超过 TTL 仍待支付则自动关闭订单。
    阈值可用 PAY_QUERY_INTERVAL_SEC / PAY_ORDER_TTL_SEC 环境变量调整，便于测试。
    """
    interval = int(os.getenv("PAY_QUERY_INTERVAL_SEC", "15") or 15)
    ttl = int(os.getenv("PAY_ORDER_TTL_SEC", "900") or 900)
    deadline = time.time() + ttl
    while time.time() < deadline:
        time.sleep(interval)
        order = pay_db.get_order(out_trade_no)
        if not order or order["status"] != pay_db.OrderStatus.PENDING_PAY:
            return  # 已进入其它状态，守护结束
        # 主动查单兜底（mock 模式始终返回 NOTPAY，不会误触发）
        q = wxpay.query_order(out_trade_no)
        trade_state = str(q.get("trade_state", ""))
        if trade_state == "SUCCESS":
            pay_db.add_event(out_trade_no, out_trade_no, "pay_success_by_query",
                             {"transaction_id": q.get("transaction_id") or ""})
            _handle_pay_success({
                "out_trade_no": out_trade_no,
                "transaction_id": q.get("transaction_id") or "QUERY_" + out_trade_no,
            })
            return
    # 超时仍未支付 → 关闭
    order = pay_db.get_order(out_trade_no)
    if order and order["status"] == pay_db.OrderStatus.PENDING_PAY:
        if pay_db.transition_order(
            out_trade_no, pay_db.OrderStatus.CLOSED,
            allowed_from=[pay_db.OrderStatus.PENDING_PAY],
        ):
            pay_db.add_event(out_trade_no, out_trade_no, "order_closed", {"reason": "timeout"})
            print(f"[支付] 订单 {out_trade_no} 超时未支付，已关闭")


# ── 下单 ──────────────────────────────────────────────────────────────────────
@router.post("/api/pay/create-order")
async def create_order(request: Request):
    payload = await _json_body(request)
    question_type = str(payload.get("questionType") or payload.get("question_type") or "ESSAY").upper()
    if question_type not in ("SMALL", "ESSAY"):
        question_type = "ESSAY"
    amount = wxpay.price_cents(question_type)
    out_trade_no = wxpay.make_out_trade_no()
    # mock 模式可指定批改结果：success | fail | fallback；真实模式忽略
    mock_result = None
    if wxpay.is_mock():
        mr = payload.get("mockGradeResult")
        mock_result = mr if mr in ("success", "fail", "fallback") else "success"

    # 真实模式下异步批改需要作答数据；前端下单时一并提交，存进订单
    grade_payload = payload.get("gradePayload")
    pay_db.create_order(
        out_trade_no=out_trade_no,
        question_type=question_type,
        amount_cents=amount,
        question_key=payload.get("questionKey") or payload.get("questionId"),
        paper_id=payload.get("paperId"),
        mock_grade_result=mock_result,
    )
    if grade_payload:
        pay_db.update_grade_payload(out_trade_no, json.dumps(grade_payload, ensure_ascii=False))
    pay_db.add_event(out_trade_no, out_trade_no, "order_created", {"amount_cents": amount, "type": question_type})

    # 守护线程：支付回调丢失时主动查单兜底 + 超时未支付自动关闭订单
    t = threading.Thread(target=_watch_pending_order, args=(out_trade_no,), daemon=True)
    t.start()

    result = wxpay.native_prepay(out_trade_no, amount, description="申论批改-" + ("小题" if question_type == "SMALL" else "大作文"))
    if result.get("error"):
        return JSONResponse({"code": 1, "message": "下单失败", "detail": result["error"]}, status_code=502)
    return {
        "code": 0,
        "out_trade_no": out_trade_no,
        "code_url": result.get("code_url"),
        "amount_cents": amount,
        "mock": wxpay.is_mock(),
    }


# ── 回调（支付成功 + 退款结果共用）────────────────────────────────────────────
@router.post("/api/pay/notify")
async def pay_notify(request: Request):
    body = await request.body()
    headers = {k.lower(): v for k, v in request.headers.items()}

    if not wxpay.verify_callback(headers, body):
        return JSONResponse({"code": "FAIL", "message": "验签失败"}, status_code=401)

    try:
        data = json.loads(body.decode("utf-8"))
    except Exception:
        return JSONResponse({"code": "FAIL", "message": "报文解析失败"}, status_code=400)

    event_type = data.get("event_type", "")
    resource = data.get("resource", {})

    # mock 模式：回调报文里 resource 是明文字段；真实模式需解密
    detail = wxpay.decrypt_resource(resource) if resource else data

    if event_type == "TRANSACTION.SUCCESS" or data.get("mock_pay_success"):
        return _handle_pay_success(detail)
    if event_type == "REFUND.SUCCESS" or data.get("mock_refund_success"):
        return _handle_refund_success(detail)
    # 微信 V3 退款结果通知只有 SUCCESS / ABNORMAL / CLOSED 三种
    if event_type in ("REFUND.ABNORMAL", "REFUND.CLOSED", "REFUND.FAILED"):
        return _handle_refund_failed(detail, event_type)

    # 未知事件也应答成功，避免微信反复重发
    return {"code": "SUCCESS", "message": "OK"}


def _handle_pay_success(detail: Dict[str, Any]):
    out_trade_no = detail.get("out_trade_no")
    transaction_id = detail.get("transaction_id") or detail.get("id") or ""
    if not out_trade_no:
        return JSONResponse({"code": "FAIL", "message": "缺少订单号"}, status_code=400)

    # 幂等去重：dedup_key 用订单号（微信可能重复通知同一笔支付）
    is_new = pay_db.add_event(out_trade_no, out_trade_no, "pay_success", {"transaction_id": transaction_id})
    order = pay_db.get_order(out_trade_no)
    if not order:
        return {"code": "SUCCESS", "message": "OK"}  # 未知订单，应答成功避免重发

    # 金额校验：以回调实付总额与订单金额比对，防止错单/金额被改
    paid_total = (detail.get("amount") or {}).get("total")
    amount_mismatch = paid_total is not None and int(paid_total) != int(order["amount_cents"])
    if amount_mismatch:
        pay_db.add_event(out_trade_no, out_trade_no, "amount_mismatch",
                         {"paid_total": paid_total, "order_amount": order["amount_cents"]})
        print(f"[支付] 订单 {out_trade_no} 金额不一致：回调 {paid_total} vs 订单 {order['amount_cents']}")

    was_closed = order["status"] == pay_db.OrderStatus.CLOSED

    # 允许从 CLOSED 恢复：用户可能在订单超时关闭后仍扫码付款成功。
    # 钱已经到账，必须给货或退款，绝不能停在 CLOSED 不管。
    changed = pay_db.transition_order(
        out_trade_no, pay_db.OrderStatus.PAID,
        allowed_from=[pay_db.OrderStatus.PENDING_PAY, pay_db.OrderStatus.CLOSED],
        transaction_id=transaction_id, paid_at=pay_db._now(),
    )
    if not changed:
        print(f"[支付] 订单 {out_trade_no} 支付回调重复或状态不允许，跳过（新事件={is_new}）")
        return {"code": "SUCCESS", "message": "OK"}

    if was_closed:
        pay_db.add_event(out_trade_no, out_trade_no, "pay_success_after_closed",
                         {"transaction_id": transaction_id})

    # 金额不符不交付，直接按实付金额全额退款
    if amount_mismatch:
        fail_reason = f"支付金额与订单金额不一致（回调 {paid_total} 分 / 订单 {order['amount_cents']} 分）"
        pay_db.transition_order(out_trade_no, pay_db.OrderStatus.REFUNDING,
                                allowed_from=[pay_db.OrderStatus.PAID], fail_reason=fail_reason)
        _do_refund(out_trade_no, int(paid_total), fail_reason)
        return {"code": "SUCCESS", "message": "OK"}

    # 异步触发批改（不阻塞回调应答）
    t = threading.Thread(target=_async_grade, args=(out_trade_no,), daemon=True)
    t.start()
    print(f"[支付] 订单 {out_trade_no} 支付成功，已触发异步批改（新事件={is_new}，原状态={'CLOSED' if was_closed else 'PENDING_PAY'}）")
    return {"code": "SUCCESS", "message": "OK"}


def _handle_refund_success(detail: Dict[str, Any]):
    out_refund_no = detail.get("out_refund_no") or detail.get("refund_id")
    # 反查订单号
    out_trade_no = detail.get("out_trade_no")
    if not out_trade_no and out_refund_no:
        refund = pay_db.get_refund(out_refund_no)
        out_trade_no = refund.get("out_trade_no") if refund else None
    pay_db.add_event(out_trade_no, out_trade_no, "refund_success", {"out_refund_no": out_refund_no}) if out_trade_no else None
    if out_refund_no:
        pay_db.transition_refund(
            out_refund_no, pay_db.RefundStatus.SUCCESS,
            allowed_from=[pay_db.RefundStatus.PENDING, pay_db.RefundStatus.PROCESSING],
            refund_id=detail.get("refund_id") or out_refund_no,
        )
    if out_trade_no:
        pay_db.transition_order(
            out_trade_no, pay_db.OrderStatus.REFUNDED,
            allowed_from=[pay_db.OrderStatus.REFUNDING],
        )
    print(f"[支付] 退款成功回调: {out_refund_no} / 订单 {out_trade_no}")
    return {"code": "SUCCESS", "message": "OK"}


def _handle_refund_failed(detail: Dict[str, Any], event_type: str):
    out_refund_no = detail.get("out_refund_no")
    out_trade_no = detail.get("out_trade_no")
    if not out_trade_no and out_refund_no:
        refund = pay_db.get_refund(out_refund_no)
        out_trade_no = refund.get("out_trade_no") if refund else None
    if out_refund_no:
        pay_db.transition_refund(
            out_refund_no, pay_db.RefundStatus.FAILED,
            allowed_from=[pay_db.RefundStatus.PENDING, pay_db.RefundStatus.PROCESSING],
        )
    if out_trade_no:
        pay_db.add_event(out_trade_no, out_trade_no, "refund_failed", {"event": event_type})
        pay_db.transition_order(
            out_trade_no, pay_db.OrderStatus.REFUND_FAILED,
            allowed_from=[pay_db.OrderStatus.REFUNDING],
        )
    return {"code": "SUCCESS", "message": "OK"}


# ── 异步批改 + 技术失败自动退款 ───────────────────────────────────────────────
def _async_grade(out_trade_no: str):
    order = pay_db.get_order(out_trade_no)
    if not order:
        return
    # 只有刚支付的订单才批改
    if not pay_db.transition_order(
        out_trade_no, pay_db.OrderStatus.GRADING,
        allowed_from=[pay_db.OrderStatus.PAID],
    ):
        return

    failed = False
    fail_reason = ""
    grade_result: Dict[str, Any] = {}

    if wxpay.is_mock():
        import time
        time.sleep(_MOCK_GRADE_DELAY)
        outcome = order.get("mock_grade_result") or "success"
        if outcome == "fail":
            failed, fail_reason = True, "mock: 批改接口 HTTP 500"
        elif outcome == "fallback":
            failed, fail_reason = True, "mock: 0分兜底报告（解析异常）"
        else:
            grade_result = {"content": "（mock 批改报告正文）本次申论批改完成。", "score": 78, "maxScore": 100}
    else:
        # 真实模式：调用本地 /api/grade，按响应判断技术失败
        try:
            grade_result, failed, fail_reason = _call_grade_real(order)
        except Exception as e:
            failed, fail_reason = True, f"批改调用异常: {e}"

    if not failed:
        pay_db.transition_order(
            out_trade_no, pay_db.OrderStatus.COMPLETED,
            allowed_from=[pay_db.OrderStatus.GRADING],
            grade_result=json.dumps(grade_result, ensure_ascii=False),
        )
        pay_db.add_event(out_trade_no, out_trade_no, "grade_success", {"score": grade_result.get("score")})
        print(f"[支付] 订单 {out_trade_no} 批改完成")
        return

    # ── 技术失败 → 自动全额退款 ──
    pay_db.add_event(out_trade_no, out_trade_no, "grade_failed", {"reason": fail_reason})
    if not pay_db.transition_order(
        out_trade_no, pay_db.OrderStatus.REFUNDING,
        allowed_from=[pay_db.OrderStatus.GRADING],
        fail_reason=fail_reason,
    ):
        return
    _do_refund(out_trade_no, order["amount_cents"], fail_reason)


def _grade_internal_base() -> str:
    """批改服务基地址。优先 GRADE_INTERNAL_URL；
    未配置时回退到本机当前端口（Render 等平台用 PORT 环境变量注入，不是固定 8000）。"""
    url = (os.getenv("GRADE_INTERNAL_URL") or "").strip().rstrip("/")
    if url:
        return url
    port = (os.getenv("PORT") or "8000").strip()
    return f"http://127.0.0.1:{port}"


def _call_grade_real(order: Dict[str, Any]) -> tuple:
    """真实模式：从订单取出作答快照调 /api/grade。
    地址由 GRADE_INTERNAL_URL 配置；未配则用本机 PORT 推断。"""
    import urllib.request
    import urllib.error
    payload = json.loads(order.get("grade_payload") or "{}")
    if not payload:
        return {}, True, "订单缺少批改所需作答数据（grade_payload）"
    grade_url = _grade_internal_base()
    req = urllib.request.Request(
        f"{grade_url}/api/grade",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=200) as resp:
            result = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        return {}, True, f"批改 HTTP {e.code}"
    except Exception as e:
        return {}, True, f"批改调用异常: {e}"
    # 技术失败判定：无正文 / 0分兜底报告
    content = str(result.get("content") or result.get("modelRawOutput") or "").strip()
    overall = str(result.get("overallEvaluation") or "")
    if not content or "【解析异常】" in overall or "【后端模拟评分】" in overall:
        return result, True, "批改返回空正文或兜底报告"
    return result, False, ""


def _do_refund(out_trade_no: str, amount_cents: int, reason: str):
    # 防重复退款
    if pay_db.get_refund_by_order(out_trade_no):
        print(f"[支付] 订单 {out_trade_no} 已有退款单，跳过重复退款")
        return
    out_refund_no = wxpay.make_out_refund_no()
    pay_db.create_refund(out_refund_no, out_trade_no, amount_cents, reason=reason)
    result = wxpay.refund(out_trade_no, out_refund_no, amount_cents, amount_cents, reason="申论批改技术失败")
    if result.get("error"):
        pay_db.transition_refund(out_refund_no, pay_db.RefundStatus.FAILED)
        pay_db.add_event(out_trade_no, out_trade_no, "refund_request_failed", {"detail": result["error"]})
        print(f"[支付] 订单 {out_trade_no} 退款发起失败: {result['error']}")
        return
    pay_db.transition_refund(
        out_refund_no, pay_db.RefundStatus.PROCESSING,
        allowed_from=[pay_db.RefundStatus.PENDING],
        refund_id=result.get("id") or out_refund_no,
    )
    pay_db.add_event(out_trade_no, out_trade_no, "refund_requested", {"out_refund_no": out_refund_no})

    if not wxpay.is_mock():
        # 真实模式：以退款回调为准 + 超时主动查单兜底
        t = threading.Thread(target=_poll_refund, args=(out_refund_no, out_trade_no), daemon=True)
        t.start()
    else:
        # mock 模式：直接模拟退款成功回调
        _handle_refund_success({"out_refund_no": out_refund_no, "out_trade_no": out_trade_no})
    print(f"[支付] 订单 {out_trade_no} 已发起全额退款 {amount_cents} 分")


def _poll_refund(out_refund_no: str, out_trade_no: str, max_tries: int = 30, interval: int = 10):
    """退款状态兜底：主动查单，防止回调丢失导致状态卡住。"""
    import time
    for _ in range(max_tries):
        time.sleep(interval)
        r = wxpay.query_refund(out_refund_no)
        status = r.get("status", "")
        if status == "SUCCESS":
            _handle_refund_success({"out_refund_no": out_refund_no, "out_trade_no": out_trade_no, "refund_id": out_refund_no})
            return
        if status in ("CLOSED", "ABNORMAL", "FAIL"):
            _handle_refund_failed({"out_refund_no": out_refund_no, "out_trade_no": out_trade_no}, status)
            return
    print(f"[支付] 退款 {out_refund_no} 查单超时，订单 {out_trade_no} 仍停在 REFUNDING（需人工核查）")


# ── 状态查询 ──────────────────────────────────────────────────────────────────
@router.get("/api/pay/query/{out_trade_no}")
async def query_wechat_order(out_trade_no: str, request: Request):
    """运维查单：直接向微信查询该订单真实状态（不依赖本地订单表）。

    用途：本地订单丢失（如未配 PAY_DB_PATH 重启后）或商户平台显示异常时，
    以微信侧 trade_state 为准：SUCCESS / NOTPAY / CLOSED / REFUND / PAYERROR 等。
    """
    denied = _require_admin(request)
    if denied:
        return denied
    r = wxpay.query_order(out_trade_no)
    if r.get("error"):
        return JSONResponse(
            {"code": 1, "message": r.get("error"), "detail": r.get("detail", "")},
            status_code=502,
        )
    return {
        "code": 0,
        "out_trade_no": out_trade_no,
        "trade_state": r.get("trade_state"),
        "trade_state_desc": r.get("trade_state_desc"),
        "transaction_id": r.get("transaction_id"),
        "amount": r.get("amount"),
        "success_time": r.get("success_time"),
        "mock": bool(r.get("mock")),
    }


@router.get("/api/pay/order/{out_trade_no}")
async def get_order_status(out_trade_no: str):
    order = pay_db.get_order(out_trade_no)
    if not order:
        return JSONResponse({"code": 1, "message": "订单不存在"}, status_code=404)
    refund = pay_db.get_refund_by_order(out_trade_no)
    grade_result = json.loads(order["grade_result"]) if order.get("grade_result") else None
    return {
        "code": 0,
        "out_trade_no": out_trade_no,
        "status": order["status"],
        "amount_cents": order["amount_cents"],
        "score": grade_result.get("score") if grade_result else None,
        "grade_result": grade_result,
        "refund_status": refund["status"] if refund else None,
    }


# ── mock 测试入口 ─────────────────────────────────────────────────────────────
@router.post("/api/pay/mock/paid")
async def mock_paid(request: Request):
    if not wxpay.is_mock():
        return JSONResponse({"code": 1, "message": "仅 mock 模式可用"}, status_code=403)
    payload = await _json_body(request)
    out_trade_no = payload.get("out_trade_no")
    detail: Dict[str, Any] = {
        "out_trade_no": out_trade_no,
        "transaction_id": "MOCK_TX_" + str(out_trade_no),
    }
    # 可选：模拟回调里的实付金额，用于验证金额校验分支
    if payload.get("amount_total") is not None:
        detail["amount"] = {"total": int(payload["amount_total"])}
    return _handle_pay_success(detail)


@router.post("/api/pay/mock/close")
async def mock_close(request: Request):
    """仅 mock 模式：强制把订单置为 CLOSED，用于模拟"超时关闭后用户仍付款"。"""
    if not wxpay.is_mock():
        return JSONResponse({"code": 1, "message": "仅 mock 模式可用"}, status_code=403)
    payload = await _json_body(request)
    no = payload.get("out_trade_no")
    ok = pay_db.transition_order(no, pay_db.OrderStatus.CLOSED,
                                 allowed_from=[pay_db.OrderStatus.PENDING_PAY])
    pay_db.add_event(no, no, "order_closed", {"reason": "mock_force"})
    return {"code": 0, "closed": ok}


@router.post("/api/pay/mock/set-query-result")
async def mock_set_query_result(request: Request):
    if not wxpay.is_mock():
        return JSONResponse({"code": 1, "message": "仅 mock 模式可用"}, status_code=403)
    payload = await _json_body(request)
    wxpay.mock_set_query_result(
        payload.get("out_trade_no"), payload.get("trade_state", "NOTPAY"),
        payload.get("transaction_id", ""),
    )
    return {"code": 0, "message": "ok"}


@router.post("/api/pay/mock/refund")
async def mock_refund(request: Request):
    if not wxpay.is_mock():
        return JSONResponse({"code": 1, "message": "仅 mock 模式可用"}, status_code=403)
    payload = await _json_body(request)
    return _handle_refund_success(payload)


@router.get("/api/pay/health")
async def pay_health():
    """支付配置自检：切真实后先访问这里，确认配置齐了再收钱。"""
    problems = wxpay.validate_config()
    return {
        "code": 0,
        "mode": "mock" if wxpay.is_mock() else "real",
        "ready": not problems,
        "problems": problems,
        "grade_internal_base": _grade_internal_base(),
        "price_cents": {"SMALL": wxpay.price_cents("SMALL"), "ESSAY": wxpay.price_cents("ESSAY")},
    }


@router.get("/api/pay/orders")
async def list_orders(request: Request, status: Optional[str] = None, limit: int = 100):
    denied = _require_admin(request)
    if denied:
        return denied
    return {"code": 0, "orders": pay_db.list_orders(status, limit)}


@router.get("/api/pay/refunds")
async def list_refunds(request: Request, limit: int = 100):
    denied = _require_admin(request)
    if denied:
        return denied
    return {"code": 0, "refunds": pay_db.list_refunds(limit)}


@router.get("/api/pay/events")
async def list_events(request: Request, out_trade_no: Optional[str] = None, limit: int = 200):
    denied = _require_admin(request)
    if denied:
        return denied
    return {"code": 0, "events": pay_db.list_events(out_trade_no, limit)}


async def _json_body(request: Request) -> Dict[str, Any]:
    try:
        return await request.json()
    except Exception:
        return {}


# ── 真实模式启动自检 ──────────────────────────────────────────────────────────
# 不阻断启动（避免整站不可用），但把问题打印出来，且 /api/pay/health 会标记 not ready。
if not wxpay.is_mock():
    _problems = wxpay.validate_config()
    if _problems:
        print("=" * 64)
        print("[微信支付] 真实模式配置自检未通过，支付链路将不可用：")
        for _p in _problems:
            print(f"  - {_p}")
        print("  参考 docs/prd/wechat-pay/CONFIG_GUIDE.md")
        print("=" * 64)
    else:
        print("[微信支付] 真实模式配置自检通过")


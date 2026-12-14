"""
支付模块数据层：订单 / 退款 / 事件日志。

存储策略（与 stats_db.py 保持一致）：
1. 设置 PAY_DB_PATH → 用该路径的 SQLite 文件持久化
2. 未设置 → SQLite 内存库 + 旁写 JSON（无持久磁盘的部署可用，重启后丢失）

金额一律以「分」为单位的整数存储，避免浮点误差。
所有写操作加锁，状态流转用 CAS（带前置状态条件）保证幂等。
"""

import json
import os
import sqlite3
import threading
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

_SQLITE_PATH = (os.getenv("PAY_DB_PATH") or "").strip()
_JSON_FALLBACK = os.path.join(os.path.dirname(os.path.abspath(__file__)), "pay_data.json")

_lock = threading.RLock()
_conn: Optional[sqlite3.Connection] = None

TZ_CN = timezone(timedelta(hours=8))


def _now() -> str:
    return datetime.now(TZ_CN).strftime("%Y-%m-%dT%H:%M:%S%z")


# ── 订单 / 退款状态 ──────────────────────────────────────────────────────────
class OrderStatus:
    PENDING_PAY = "PENDING_PAY"
    PAID = "PAID"
    GRADING = "GRADING"
    COMPLETED = "COMPLETED"
    REFUNDING = "REFUNDING"
    REFUNDED = "REFUNDED"
    REFUND_FAILED = "REFUND_FAILED"
    PAY_FAILED = "PAY_FAILED"
    CLOSED = "CLOSED"


class RefundStatus:
    PENDING = "PENDING"
    PROCESSING = "PROCESSING"
    SUCCESS = "SUCCESS"
    FAILED = "FAILED"


# ── 初始化 ────────────────────────────────────────────────────────────────────
def _create_schema(conn: sqlite3.Connection):
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS orders (
            out_trade_no     TEXT PRIMARY KEY,
            question_type    TEXT NOT NULL,
            question_key     TEXT,
            paper_id         TEXT,
            amount_cents     INTEGER NOT NULL,
            status           TEXT NOT NULL,
            transaction_id   TEXT,
            mock_grade_result TEXT,
            grade_payload    TEXT,
            grade_result     TEXT,
            fail_reason      TEXT,
            created_at       TEXT NOT NULL,
            paid_at          TEXT,
            updated_at       TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS refunds (
            out_refund_no    TEXT PRIMARY KEY,
            out_trade_no     TEXT NOT NULL,
            amount_cents     INTEGER NOT NULL,
            reason           TEXT,
            status           TEXT NOT NULL,
            refund_id        TEXT,
            created_at       TEXT NOT NULL,
            updated_at       TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS payment_events (
            id               INTEGER PRIMARY KEY AUTOINCREMENT,
            dedup_key        TEXT NOT NULL UNIQUE,
            out_trade_no     TEXT,
            event_type       TEXT NOT NULL,
            detail           TEXT,
            created_at       TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
        CREATE INDEX IF NOT EXISTS idx_refunds_trade ON refunds(out_trade_no);
        CREATE INDEX IF NOT EXISTS idx_events_trade ON payment_events(out_trade_no);
        """
    )
    conn.commit()
    # 兼容已有库：补加后加的列
    cols = {r[1] for r in conn.execute("PRAGMA table_info(orders)").fetchall()}
    if "grade_payload" not in cols:
        conn.execute("ALTER TABLE orders ADD COLUMN grade_payload TEXT")
        conn.commit()


def _load_from_json(conn: sqlite3.Connection):
    if not os.path.isfile(_JSON_FALLBACK):
        return
    try:
        with open(_JSON_FALLBACK, "r", encoding="utf-8") as f:
            data = json.load(f)
        for row in data.get("orders", []):
            conn.execute(
                "INSERT OR IGNORE INTO orders "
                "(out_trade_no,question_type,question_key,paper_id,amount_cents,status,transaction_id,"
                "mock_grade_result,grade_payload,grade_result,fail_reason,created_at,paid_at,updated_at) "
                "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    row.get("out_trade_no"), row.get("question_type"), row.get("question_key"),
                    row.get("paper_id"), row.get("amount_cents"), row.get("status"),
                    row.get("transaction_id"), row.get("mock_grade_result"), row.get("grade_payload"),
                    row.get("grade_result"), row.get("fail_reason"), row.get("created_at"),
                    row.get("paid_at"), row.get("updated_at"),
                ),
            )
        for row in data.get("refunds", []):
            conn.execute(
                "INSERT OR IGNORE INTO refunds VALUES (?,?,?,?,?,?,?,?)",
                (
                    row.get("out_refund_no"), row.get("out_trade_no"), row.get("amount_cents"),
                    row.get("reason"), row.get("status"), row.get("refund_id"),
                    row.get("created_at"), row.get("updated_at"),
                ),
            )
        for row in data.get("events", []):
            conn.execute(
                "INSERT OR IGNORE INTO payment_events (dedup_key,out_trade_no,event_type,detail,created_at) VALUES (?,?,?,?,?)",
                (
                    row.get("dedup_key"), row.get("out_trade_no"), row.get("event_type"),
                    row.get("detail"), row.get("created_at"),
                ),
            )
        conn.commit()
        print(f"[支付库] 从 JSON 加载历史数据")
    except Exception as e:
        print(f"[支付库] 加载 JSON 失败（忽略）: {e}")


def _persist_json(conn: sqlite3.Connection):
    try:
        # 注意：绝不能把 row_factory 改回 None。
        # 这是共享连接，改回去会导致后续所有 dict(row) 拿到裸元组而报错
        # （历史上就是这里埋的坑：第一次建单成功后，全站订单查询开始 500）。
        conn.row_factory = sqlite3.Row
        orders = [dict(r) for r in conn.execute("SELECT * FROM orders").fetchall()]
        refunds = [dict(r) for r in conn.execute("SELECT * FROM refunds").fetchall()]
        events = [dict(r) for r in conn.execute(
            "SELECT dedup_key,out_trade_no,event_type,detail,created_at FROM payment_events"
        ).fetchall()]
        with open(_JSON_FALLBACK, "w", encoding="utf-8") as f:
            json.dump({"orders": orders, "refunds": refunds, "events": events}, f, ensure_ascii=False)
    except Exception as e:
        print(f"[支付库] 写 JSON 失败（忽略）: {e}")


def init_db():
    global _conn
    with _lock:
        # 注意顺序：先把 row_factory 设好、初始化全部完成后，最后才发布 _conn。
        # 否则并发请求可能拿到"半初始化"的连接（row_factory 还是 None），
        # 导致 dict(row) 拿到裸元组而报 ValueError。
        if _SQLITE_PATH:
            conn = sqlite3.connect(_SQLITE_PATH, timeout=10.0, check_same_thread=False)
        else:
            conn = sqlite3.connect(":memory:", check_same_thread=False)
        conn.row_factory = sqlite3.Row
        _create_schema(conn)
        if not _SQLITE_PATH:
            _load_from_json(conn)
        _conn = conn
        if _SQLITE_PATH:
            print(f"[支付库] SQLite 持久化: {_SQLITE_PATH}")
        else:
            print(f"[支付库] 内存+JSON 模式（{_JSON_FALLBACK}）")


def _db() -> sqlite3.Connection:
    global _conn
    if _conn is None:
        with _lock:
            if _conn is None:
                init_db()
    return _conn


def _save_if_memory():
    if not _SQLITE_PATH:
        _persist_json(_conn)


# ── 订单 ──────────────────────────────────────────────────────────────────────
def create_order(
    out_trade_no: str,
    question_type: str,
    amount_cents: int,
    question_key: Optional[str] = None,
    paper_id: Optional[str] = None,
    mock_grade_result: Optional[str] = None,
) -> Dict[str, Any]:
    now = _now()
    with _lock:
        _db().execute(
            "INSERT INTO orders (out_trade_no,question_type,question_key,paper_id,amount_cents,status,mock_grade_result,created_at,updated_at) "
            "VALUES (?,?,?,?,?,?,?,?,?)",
            (out_trade_no, question_type, question_key, paper_id, amount_cents,
             OrderStatus.PENDING_PAY, mock_grade_result, now, now),
        )
        _db().commit()
        _save_if_memory()
    return get_order(out_trade_no)


def get_order(out_trade_no: str) -> Optional[Dict[str, Any]]:
    with _lock:
        row = _db().execute("SELECT * FROM orders WHERE out_trade_no=?", (out_trade_no,)).fetchone()
        return dict(row) if row else None


def transition_order(
    out_trade_no: str,
    to_status: str,
    allowed_from: Optional[List[str]] = None,
    **fields,
) -> bool:
    """CAS 状态流转：仅当当前状态在 allowed_from 内才更新，返回是否成功。"""
    with _lock:
        row = _db().execute("SELECT status FROM orders WHERE out_trade_no=?", (out_trade_no,)).fetchone()
        if not row:
            return False
        current = row["status"]
        if current == to_status:
            return False  # 幂等：已经是目标状态，不重复处理
        if allowed_from is not None and current not in allowed_from:
            return False
        sets = ["status=?", "updated_at=?"]
        vals: List[Any] = [to_status, _now()]
        for k, v in fields.items():
            sets.append(f"{k}=?")
            vals.append(v)
        vals.append(out_trade_no)
        _db().execute(f"UPDATE orders SET {','.join(sets)} WHERE out_trade_no=?", vals)
        _db().commit()
        _save_if_memory()
        return True


def update_grade_payload(out_trade_no: str, payload_json: str) -> bool:
    with _lock:
        cur = _db().execute("UPDATE orders SET grade_payload=? WHERE out_trade_no=?", (payload_json, out_trade_no))
        _db().commit()
        _save_if_memory()
        return cur.rowcount > 0


def list_orders(status: Optional[str] = None, limit: int = 100) -> List[Dict[str, Any]]:
    with _lock:
        if status:
            rows = _db().execute(
                "SELECT * FROM orders WHERE status=? ORDER BY created_at DESC LIMIT ?", (status, limit)
            ).fetchall()
        else:
            rows = _db().execute("SELECT * FROM orders ORDER BY created_at DESC LIMIT ?", (limit,)).fetchall()
        return [dict(r) for r in rows]


# ── 退款 ──────────────────────────────────────────────────────────────────────
def create_refund(
    out_refund_no: str,
    out_trade_no: str,
    amount_cents: int,
    reason: Optional[str] = None,
) -> Dict[str, Any]:
    now = _now()
    with _lock:
        _db().execute(
            "INSERT INTO refunds (out_refund_no,out_trade_no,amount_cents,reason,status,created_at,updated_at) "
            "VALUES (?,?,?,?,?,?,?)",
            (out_refund_no, out_trade_no, amount_cents, reason, RefundStatus.PENDING, now, now),
        )
        _db().commit()
        _save_if_memory()
    return get_refund(out_refund_no)


def get_refund(out_refund_no: str) -> Optional[Dict[str, Any]]:
    with _lock:
        row = _db().execute("SELECT * FROM refunds WHERE out_refund_no=?", (out_refund_no,)).fetchone()
        return dict(row) if row else None


def get_refund_by_order(out_trade_no: str) -> Optional[Dict[str, Any]]:
    with _lock:
        row = _db().execute(
            "SELECT * FROM refunds WHERE out_trade_no=? ORDER BY created_at DESC LIMIT 1", (out_trade_no,)
        ).fetchone()
        return dict(row) if row else None


def transition_refund(
    out_refund_no: str,
    to_status: str,
    allowed_from: Optional[List[str]] = None,
    **fields,
) -> bool:
    with _lock:
        row = _db().execute("SELECT status FROM refunds WHERE out_refund_no=?", (out_refund_no,)).fetchone()
        if not row:
            return False
        current = row["status"]
        if current == to_status:
            return False
        if allowed_from is not None and current not in allowed_from:
            return False
        sets = ["status=?", "updated_at=?"]
        vals: List[Any] = [to_status, _now()]
        for k, v in fields.items():
            sets.append(f"{k}=?")
            vals.append(v)
        vals.append(out_refund_no)
        _db().execute(f"UPDATE refunds SET {','.join(sets)} WHERE out_refund_no=?", vals)
        _db().commit()
        _save_if_memory()
        return True


def list_refunds(limit: int = 100) -> List[Dict[str, Any]]:
    with _lock:
        rows = _db().execute("SELECT * FROM refunds ORDER BY created_at DESC LIMIT ?", (limit,)).fetchall()
        return [dict(r) for r in rows]


# ── 事件日志（幂等去重）────────────────────────────────────────────────────────
def add_event(dedup_key: str, out_trade_no: Optional[str], event_type: str, detail: Optional[dict] = None) -> bool:
    """返回 True 表示新增，False 表示该事件已记录过（重复通知）。

    dedup_key 会自动加上 event_type 前缀，避免同一订单不同事件互相冲突。
    """
    full_key = f"{event_type}:{dedup_key}"
    with _lock:
        try:
            _db().execute(
                "INSERT INTO payment_events (dedup_key,out_trade_no,event_type,detail,created_at) VALUES (?,?,?,?,?)",
                (full_key, out_trade_no, event_type,
                 json.dumps(detail or {}, ensure_ascii=False), _now()),
            )
            _db().commit()
            _save_if_memory()
            return True
        except sqlite3.IntegrityError:
            return False


def list_events(out_trade_no: Optional[str] = None, limit: int = 200) -> List[Dict[str, Any]]:
    with _lock:
        if out_trade_no:
            rows = _db().execute(
                "SELECT * FROM payment_events WHERE out_trade_no=? ORDER BY id DESC LIMIT ?",
                (out_trade_no, limit),
            ).fetchall()
        else:
            rows = _db().execute("SELECT * FROM payment_events ORDER BY id DESC LIMIT ?", (limit,)).fetchall()
        return [dict(r) for r in rows]


# 模块加载即初始化
init_db()

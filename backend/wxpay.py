"""
微信支付 API v3 服务封装（Native 支付 + 退款）。

双模式：
- PAY_MOCK=true（默认，无凭据时）：返回模拟 code_url / 模拟回调数据，零外部依赖，便于本地开发测试。
- PAY_MOCK=false（真实联调）：需配置商户凭据，签名/验签/解密依赖 cryptography 库。

环境变量（真实模式必需）：
    PAY_MOCK=false
    WXPAY_MCHID            商户号
    WXPAY_APPID            关联 APPID
    WXPAY_API_V3_KEY       32 位 API v3 密钥
    WXPAY_SERIAL_NO        商户 API 证书序列号
    WXPAY_PRIVATE_KEY_PATH 商户私钥 apiclient_key.pem 路径
    WXPAY_PLATFORM_PUBLIC_KEY_PATH 微信支付公钥 PEM 路径（推荐，回调验签用）
    WXPAY_PLATFORM_CERT_PATH 微信平台证书 PEM 路径（二选一，回退用）
    WXPAY_NOTIFY_URL       支付/退款回调公网地址，如 https://xx/api/pay/notify

完整配置指引见 docs/prd/wechat-pay/CONFIG_GUIDE.md

接口（V3）：
    下单   POST /v3/pay/transactions/native      -> code_url
    查单   GET  /v3/pay/transactions/out-trade-no/{no}?mchid=  -> trade_state
    退款   POST /v3/refund/domestic/refunds       -> status
    查退款 GET  /v3/refund/domestic/refunds/{no}  -> status
"""

import base64
import json
import os
import re
import secrets
import time
import urllib.request
import urllib.error
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Optional

_API_BASE = "https://api.mch.weixin.qq.com"

# 先加载 backend/.env（若存在），必须在读取 PAY_MOCK 之前，
# 否则本地把配置写在 .env 里会不生效。平台注入的环境变量优先级更高。
try:
    from env_boot import load_dotenv as _load_dotenv
    _load_dotenv()
except Exception:
    pass

_MOCK = os.getenv("PAY_MOCK", "true").strip().lower() != "false"


def is_mock() -> bool:
    return _MOCK


def _cfg(name: str, default: str = "") -> str:
    return (os.getenv(name) or default).strip()


def _pem_wrap(b64: str, label: str) -> bytes:
    """把 base64 正文按 64 列折行，补回 PEM 头尾行。"""
    lines = [b64[i:i + 64] for i in range(0, len(b64), 64)]
    return (f"-----BEGIN {label}-----\n" + "\n".join(lines) + f"\n-----END {label}-----\n").encode()


_PEM_LABELS = {
    "private": "PRIVATE KEY",
    "rsa": "RSA PRIVATE KEY",
    "public": "PUBLIC KEY",
    "cert": "CERTIFICATE",
}


def _read_pem(path: str, kind: str = "auto") -> bytes:
    """读取 PEM 文件，并兼容常见的粘贴错误。

    在平台面板粘贴多行 PEM 时常出现三类损坏：
    1) 换行被存成字面量 "\\n"；
    2) 整个 PEM 被压成一行，换行全部丢失；
    3) 只粘了 base64 正文，-----BEGIN/-----END----- 两行被漏掉。
    前两种通过重排折行修复；第三种按用途（kind）补回头尾行。
    """
    with open(path, "rb") as f:
        data = f.read()

    data = data.strip()
    # 去掉可能被一起粘进来的包裹引号
    if len(data) >= 2 and data[:1] in (b'"', b"'") and data[-1:] == data[:1]:
        data = data[1:-1].strip()

    text = data.decode("utf-8", "ignore").replace("\\n", "\n").replace("\\r", "\r")

    if "-----BEGIN" in text:
        # 带加密头的 PEM（Proc-Type/DEK-Info）不能重排，原样返回
        if "Proc-Type:" in text:
            return text.encode()
        m = re.search(r"-----BEGIN ([A-Z0-9 ]+)-----(.*?)-----END \1-----", text, re.S)
        if not m:
            return text.encode()
        label, body = m.group(1), m.group(2)
        b64 = "".join(body.split())
        return _pem_wrap(b64, label) if b64 else text.encode()

    # 只有 base64 正文：按用途补回 PEM 头尾
    b64 = "".join(text.split())
    if b64 and re.fullmatch(r"[A-Za-z0-9+/=]+", b64):
        label = _PEM_LABELS.get(kind)
        if label:
            return _pem_wrap(b64, label)
    return data


def load_private_key(path: str):
    """加载商户私钥；自动兼容 PKCS#8 与 PKCS#1，以及缺少头尾行的粘贴。"""
    from cryptography.hazmat.primitives import serialization
    try:
        return serialization.load_pem_private_key(_read_pem(path, "private"), password=None)
    except Exception:
        # 可能是 PKCS#1（RSA PRIVATE KEY）格式
        return serialization.load_pem_private_key(_read_pem(path, "rsa"), password=None)


def load_verify_key(public_key_path: str = "", cert_path: str = ""):
    """加载回调验签用的公钥：优先微信支付公钥，回退平台证书。"""
    from cryptography.hazmat.primitives import serialization
    from cryptography.x509 import load_pem_x509_certificate
    if public_key_path:
        return serialization.load_pem_public_key(_read_pem(public_key_path, "public"))
    if cert_path:
        return load_pem_x509_certificate(_read_pem(cert_path, "cert")).public_key()
    raise RuntimeError("未配置验签公钥/平台证书")


# ── V3 签名 / 验签 / 解密（仅真实模式用到）────────────────────────────────────
def _build_auth(method: str, url_path: str, body: str) -> str:
    """生成 Authorization 头（WECHATPAY2-SHA256-RSA2048）。"""
    try:
        from cryptography.hazmat.primitives import hashes, serialization
        from cryptography.hazmat.primitives.asymmetric import padding
    except ImportError:
        raise RuntimeError("真实支付模式需要 cryptography 库：pip install cryptography")

    mchid = _cfg("WXPAY_MCHID")
    serial = _cfg("WXPAY_SERIAL_NO")
    key_path = _cfg("WXPAY_PRIVATE_KEY_PATH")
    if not all([mchid, serial, key_path]):
        raise RuntimeError("缺少商户凭据：WXPAY_MCHID / WXPAY_SERIAL_NO / WXPAY_PRIVATE_KEY_PATH")
    private_key = load_private_key(key_path)

    timestamp = str(int(time.time()))
    nonce = secrets.token_hex(16)
    message = f"{method}\n{url_path}\n{timestamp}\n{nonce}\n{body}\n"
    signature = base64.b64encode(
        private_key.sign(message.encode("utf-8"), padding.PKCS1v15(), hashes.SHA256())
    ).decode()
    return (
        f'WECHATPAY2-SHA256-RSA2048 mchid="{mchid}",nonce_str="{nonce}",'
        f'signature="{signature}",timestamp="{timestamp}",serial_no="{serial}"'
    )


def verify_callback(headers: Dict[str, str], body: bytes) -> bool:
    """V3 回调验签。mock 模式返回 True。

    验签公钥来源二选一（优先公钥，回退平台证书）：
    - WXPAY_PLATFORM_PUBLIC_KEY_PATH：微信支付公钥（2026 官方推荐，长期有效）
    - WXPAY_PLATFORM_CERT_PATH：平台证书（传统方式，会过期需更换）
    """
    if _MOCK:
        return True
    try:
        from cryptography.hazmat.primitives import hashes, serialization
        from cryptography.hazmat.primitives.asymmetric import padding
        from cryptography.x509 import load_pem_x509_certificate
    except ImportError:
        return False
    try:
        timestamp = headers.get("wechatpay-timestamp", "")
        nonce = headers.get("wechatpay-nonce", "")
        signature = headers.get("wechatpay-signature", "")
        msg = f"{timestamp}\n{nonce}\n{body.decode('utf-8')}\n"

        pub_path = _cfg("WXPAY_PLATFORM_PUBLIC_KEY_PATH")
        cert_path = _cfg("WXPAY_PLATFORM_CERT_PATH")
        if not pub_path and not cert_path:
            print("[微信支付] 未配置验签公钥/平台证书，无法验签")
            return False
        public_key = load_verify_key(pub_path, cert_path)

        public_key.verify(
            base64.b64decode(signature), msg.encode("utf-8"),
            padding.PKCS1v15(), hashes.SHA256(),
        )
        return True
    except Exception as e:
        print(f"[微信支付] 回调验签失败: {e}")
        return False


def decrypt_resource(resource: Dict[str, Any]) -> Dict[str, Any]:
    """V3 回调 resource 解密（AES-256-GCM）。mock 模式下 resource 已明文。"""
    if _MOCK:
        return resource
    try:
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    except ImportError:
        print("[微信支付] 回调解密失败：缺少 cryptography 库")
        return {}
    try:
        key = _cfg("WXPAY_API_V3_KEY").encode("utf-8")
        if len(key) != 32:
            # AES-256-GCM 要求 32 字节；密钥配错时给出明确提示，避免静默返回空
            print(f"[微信支付] 回调解密失败：WXPAY_API_V3_KEY 长度应为 32 字节，当前 {len(key)}")
            return {}
        nonce = resource["nonce"].encode("utf-8")
        aad = resource.get("associated_data", "").encode("utf-8")
        ciphertext = base64.b64decode(resource["ciphertext"])
        plain = AESGCM(key).decrypt(nonce, ciphertext, aad)
        return json.loads(plain.decode("utf-8"))
    except Exception as e:
        print(f"[微信支付] 回调解密失败: {e}")
        return {}


# ── HTTP 调用 ─────────────────────────────────────────────────────────────────
def _request(method: str, url_path: str, body_obj: Optional[dict] = None) -> Dict[str, Any]:
    body = json.dumps(body_obj, ensure_ascii=False, separators=(",", ":")) if body_obj is not None else ""
    try:
        # 签名在构造请求时完成，必须放进 try：私钥缺失/损坏时应返回可读错误，
        # 而不是抛出去变成 500。
        req = urllib.request.Request(
            _API_BASE + url_path,
            data=body.encode("utf-8") if body else None,
            method=method,
            headers={
                "Authorization": _build_auth(method, url_path, body),
                "Accept": "application/json",
                "Content-Type": "application/json",
                "User-Agent": "shenlun-pay/1.0",
            },
        )
    except Exception as e:
        print(f"[微信支付] 请求签名失败: {e}")
        return {"error": f"请求签名失败: {e}"}
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "ignore")
        print(f"[微信支付] HTTP {e.code}: {detail}")
        return {"error": f"HTTP {e.code}", "detail": detail}
    except Exception as e:
        print(f"[微信支付] 请求失败: {e}")
        return {"error": str(e)}


# ── 业务接口 ──────────────────────────────────────────────────────────────────
def _time_expire(ttl_sec: int) -> str:
    """生成微信要求的 RFC3339 失效时间（东八区），用于与本地订单 TTL 对齐。"""
    tz = timezone(timedelta(hours=8))
    dt = datetime.now(tz) + timedelta(seconds=ttl_sec)
    return dt.strftime("%Y-%m-%dT%H:%M:%S+08:00")


def native_prepay(out_trade_no: str, amount_cents: int, description: str = "申论批改") -> Dict[str, Any]:
    """Native 下单，返回 code_url（供前端生成二维码）。

    time_expire 与本地订单关闭时限（PAY_ORDER_TTL_SEC）保持一致：
    否则会出现「本地已 CLOSED，用户仍能扫码付款」的收钱不发货风险。
    """
    if _MOCK:
        # 模拟：code_url 里带订单号，前端扫码后可用它定位订单
        return {"code_url": f"weixin://wxpay/bizpayurl?mock=1&out_trade_no={out_trade_no}", "mock": True}
    notify_url = _cfg("WXPAY_NOTIFY_URL")
    if not notify_url:
        return {"error": "未配置 WXPAY_NOTIFY_URL"}
    ttl = int(os.getenv("PAY_ORDER_TTL_SEC", "900") or 900)
    return _request("POST", "/v3/pay/transactions/native", {
        "appid": _cfg("WXPAY_APPID"),
        "mchid": _cfg("WXPAY_MCHID"),
        "description": description,
        "out_trade_no": out_trade_no,
        "time_expire": _time_expire(ttl),
        "notify_url": notify_url,
        "amount": {"total": amount_cents, "currency": "CNY"},
    })


# mock 模式：测试可预置某订单的查单结果，验证"回调丢失→主动查单兜底"
_MOCK_QUERY_RESULTS: Dict[str, Dict[str, Any]] = {}


def mock_set_query_result(out_trade_no: str, trade_state: str, transaction_id: str = ""):
    """仅 mock 模式：预置查单结果，供测试查单兜底逻辑。"""
    _MOCK_QUERY_RESULTS[out_trade_no] = {"trade_state": trade_state, "transaction_id": transaction_id}


def query_order(out_trade_no: str) -> Dict[str, Any]:
    """查单，返回 trade_state。"""
    if _MOCK:
        if out_trade_no in _MOCK_QUERY_RESULTS:
            return dict(_MOCK_QUERY_RESULTS[out_trade_no])
        return {"trade_state": "NOTPAY", "mock": True}
    mchid = _cfg("WXPAY_MCHID")
    return _request("GET", f"/v3/pay/transactions/out-trade-no/{out_trade_no}?mchid={mchid}")


def refund(out_trade_no: str, out_refund_no: str, refund_cents: int, total_cents: int, reason: str = "批改失败") -> Dict[str, Any]:
    """发起退款，返回 status。"""
    if _MOCK:
        return {"status": "SUCCESS", "out_refund_no": out_refund_no, "mock": True}
    notify_url = _cfg("WXPAY_NOTIFY_URL")
    body: Dict[str, Any] = {
        "out_trade_no": out_trade_no,
        "out_refund_no": out_refund_no,
        "reason": reason,
        "amount": {"refund": refund_cents, "total": total_cents, "currency": "CNY"},
    }
    if notify_url:
        body["notify_url"] = notify_url
    return _request("POST", "/v3/refund/domestic/refunds", body)


def query_refund(out_refund_no: str) -> Dict[str, Any]:
    """查退款单，返回 status。"""
    if _MOCK:
        return {"status": "SUCCESS", "mock": True}
    return _request("GET", f"/v3/refund/domestic/refunds/{out_refund_no}")


def make_out_trade_no() -> str:
    """生成商户订单号：时间+随机，32 位内、仅数字字母。"""
    ts = datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S")
    return f"{ts}{secrets.token_hex(5)}"


def make_out_refund_no() -> str:
    ts = datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S")
    return f"RF{ts}{secrets.token_hex(4)}"


def price_cents(question_type: str) -> int:
    """实际收款价（限时促销）：小题 0.19 元=19 分，大作文 0.39 元=39 分。
    原价 0.49/0.99 仅作前端划线对比展示，不参与收款。"""
    return 19 if str(question_type).upper() == "SMALL" else 39


# ── 配置自检（真实模式启动时调用）────────────────────────────────────────────
def validate_config() -> list:
    """检查真实模式必需配置，返回问题列表；空列表表示通过。mock 模式恒通过。"""
    if _MOCK:
        return []
    problems = []

    for name in ("WXPAY_MCHID", "WXPAY_APPID", "WXPAY_SERIAL_NO",
                 "WXPAY_PRIVATE_KEY_PATH", "WXPAY_NOTIFY_URL"):
        if not _cfg(name):
            problems.append(f"缺少环境变量 {name}")

    key = _cfg("WXPAY_API_V3_KEY")
    if not key:
        problems.append("缺少环境变量 WXPAY_API_V3_KEY")
    elif len(key.encode("utf-8")) != 32:
        problems.append(f"WXPAY_API_V3_KEY 必须是 32 个字符，当前 {len(key)} 个")

    pk = _cfg("WXPAY_PRIVATE_KEY_PATH")
    if pk and not os.path.exists(pk):
        problems.append(f"商户私钥文件不存在：{pk}")

    pub = _cfg("WXPAY_PLATFORM_PUBLIC_KEY_PATH")
    cert = _cfg("WXPAY_PLATFORM_CERT_PATH")
    if not pub and not cert:
        problems.append("缺少验签公钥：需配置 WXPAY_PLATFORM_PUBLIC_KEY_PATH 或 WXPAY_PLATFORM_CERT_PATH")
    for p in (pub, cert):
        if p and not os.path.exists(p):
            problems.append(f"验签公钥/证书文件不存在：{p}")

    nu = _cfg("WXPAY_NOTIFY_URL")
    if nu:
        if not nu.startswith("https://"):
            problems.append("WXPAY_NOTIFY_URL 必须是 https:// 地址（微信要求）")
        if "?" in nu:
            problems.append("WXPAY_NOTIFY_URL 不能带查询参数（微信要求）")

    try:
        import cryptography  # noqa: F401
        from cryptography.hazmat.primitives import serialization as _ser
    except ImportError:
        problems.append("缺少 cryptography 库：pip install cryptography")
        _ser = None

    # 真正解析密钥内容：文件存在但内容坏了（粘贴丢换行/粘成证书）也能在这里发现，
    # 不必等到用户付款时才报错。失败时附带文件首段（PEM 首行只是标记，不涉密），便于定位。
    def _head_of(p: str) -> str:
        try:
            with open(p, "rb") as f:
                return f.read(48).decode("utf-8", "ignore").replace("\n", "\\n").replace("\r", "")
        except Exception:
            return "(读取失败)"

    if _ser is not None:
        if pk and os.path.exists(pk):
            try:
                load_private_key(pk)
            except Exception as e:
                problems.append(
                    f"商户私钥无法解析（{type(e).__name__}）：文件开头=\"{_head_of(pk)}\"；"
                    "应为 -----BEGIN PRIVATE KEY----- 或 BEGIN RSA PRIVATE KEY"
                )
        if pub and os.path.exists(pub):
            try:
                load_verify_key(pub, "")
            except Exception:
                problems.append(
                    f"微信支付公钥无法解析：文件开头=\"{_head_of(pub)}\"；"
                    "应为 -----BEGIN PUBLIC KEY-----"
                )
        if cert and os.path.exists(cert):
            try:
                load_verify_key("", cert)
            except Exception:
                problems.append(
                    f"平台证书无法解析：文件开头=\"{_head_of(cert)}\"；"
                    "应为 -----BEGIN CERTIFICATE-----"
                )

    return problems


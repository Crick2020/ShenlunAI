#!/usr/bin/env python3
"""
微信支付 V3 密码学逻辑离线验证（不联网、不需要真实凭据）。

真实模式下"签名 / 验签 / 回调解密"这三段代码此前从未被执行过，
本脚本用自签密钥在本地验证它们的正确性，避免切真实后才发现算错。

用法：
    PAY_MOCK=false python3 test_pay_realcrypto.py

覆盖：
  1. 请求签名：_build_auth 生成的 Authorization 头可被对应公钥验签通过
  2. 回调验签：正确签名返回 True，篡改报文返回 False
  3. 回调解密：AES-256-GCM 加解密往返一致；密钥长度错误时安全返回空
"""
import base64
import json
import os
import sys
import tempfile

# 必须在导入 wxpay 前设置：模块级读取 PAY_MOCK
os.environ["PAY_MOCK"] = "false"

try:
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import padding, rsa
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
except ImportError:
    print("需要 cryptography：pip install cryptography")
    sys.exit(1)

TMP = tempfile.mkdtemp(prefix="wxpay_test_")
KEY_PATH = os.path.join(TMP, "apiclient_key.pem")
PUB_PATH = os.path.join(TMP, "wechatpay_pub.pem")

# 1) 生成一对 RSA 密钥（模拟商户私钥 / 微信支付公钥）
private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
with open(KEY_PATH, "wb") as f:
    f.write(private_key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    ))
with open(PUB_PATH, "wb") as f:
    f.write(private_key.public_key().public_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PublicFormat.SubjectPublicKeyInfo,
    ))

API_V3_KEY = "0123456789abcdef0123456789abcdef"  # 32 字节
os.environ.update({
    "WXPAY_MCHID": "1900000000",
    "WXPAY_APPID": "wxtestappid000001",
    "WXPAY_SERIAL_NO": "TESTSERIAL0001",
    "WXPAY_PRIVATE_KEY_PATH": KEY_PATH,
    "WXPAY_PLATFORM_PUBLIC_KEY_PATH": PUB_PATH,
    "WXPAY_API_V3_KEY": API_V3_KEY,
    "WXPAY_NOTIFY_URL": "https://example.com/api/pay/notify",
})

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import wxpay  # noqa: E402


def check(label, cond, extra=""):
    print(("  PASS " if cond else "  FAIL ") + label + (" | " + extra if extra else ""))
    if not cond:
        raise AssertionError(label)


def parse_auth(header):
    """解析 Authorization 头为 dict。"""
    scheme, _, rest = header.partition(" ")
    out = {"_scheme": scheme}
    for part in rest.split(","):
        k, _, v = part.partition("=")
        out[k.strip()] = v.strip().strip('"')
    return out


def test_sign():
    print("\n[1] 请求签名（Authorization 头）")
    method, url, body = "POST", "/v3/pay/transactions/native", '{"appid":"wxtest"}'
    header = wxpay._build_auth(method, url, body)
    a = parse_auth(header)

    check("签名方案正确", a["_scheme"] == "WECHATPAY2-SHA256-RSA2048", a["_scheme"])
    check("包含 mchid", a.get("mchid") == "1900000000")
    check("包含 serial_no", a.get("serial_no") == "TESTSERIAL0001")
    check("包含 timestamp / nonce_str", bool(a.get("timestamp")) and bool(a.get("nonce_str")))

    # 用公钥按微信的规则独立复算并验签
    message = f"{method}\n{url}\n{a['timestamp']}\n{a['nonce_str']}\n{body}\n"
    private_key.public_key().verify(
        base64.b64decode(a["signature"]), message.encode(),
        padding.PKCS1v15(), hashes.SHA256(),
    )
    check("签名可被公钥验证通过（签名串格式正确）", True)

    # 换一个 body，原签名必须失效（证明签名确实覆盖了报文）
    bad_msg = f"{method}\n{url}\n{a['timestamp']}\n{a['nonce_str']}\n{body}X\n"
    failed = False
    try:
        private_key.public_key().verify(
            base64.b64decode(a["signature"]), bad_msg.encode(),
            padding.PKCS1v15(), hashes.SHA256(),
        )
    except Exception:
        failed = True
    check("报文被改动后签名失效", failed)


def test_verify():
    print("\n[2] 回调验签")
    body = json.dumps({"id": "evt-1", "event_type": "TRANSACTION.SUCCESS"}).encode()
    ts, nonce = "1734000000", "abcdef123456"
    msg = f"{ts}\n{nonce}\n{body.decode()}\n"
    sig = base64.b64encode(
        private_key.sign(msg.encode(), padding.PKCS1v15(), hashes.SHA256())
    ).decode()

    headers = {
        "wechatpay-timestamp": ts,
        "wechatpay-nonce": nonce,
        "wechatpay-signature": sig,
        "wechatpay-serial": "PUB_KEY_ID_TEST",
    }
    check("正确签名验签通过", wxpay.verify_callback(headers, body) is True)

    tampered = body.replace(b"SUCCESS", b"FAILEDX")
    check("篡改报文验签失败", wxpay.verify_callback(headers, tampered) is False)

    bad_sig = dict(headers, **{"wechatpay-signature": base64.b64encode(b"x" * 256).decode()})
    check("伪造签名验签失败", wxpay.verify_callback(bad_sig, body) is False)


def test_decrypt():
    print("\n[3] 回调解密（AES-256-GCM）")
    plaintext = {
        "out_trade_no": "202612140000001",
        "transaction_id": "4200001234202612140000000001",
        "trade_state": "SUCCESS",
        "amount": {"total": 19, "payer_total": 19, "currency": "CNY"},
    }
    raw = json.dumps(plaintext, ensure_ascii=False).encode()
    nonce = "abcdefghijkl"          # 12 字节
    aad = "transaction"             # 微信固定 associated_data
    ciphertext = AESGCM(API_V3_KEY.encode()).encrypt(nonce.encode(), raw, aad.encode())

    resource = {
        "algorithm": "AEAD_AES_256_GCM",
        "ciphertext": base64.b64encode(ciphertext).decode(),
        "nonce": nonce,
        "associated_data": aad,
    }
    out = wxpay.decrypt_resource(resource)
    check("解密成功且字段完整", out.get("out_trade_no") == plaintext["out_trade_no"], str(out))
    check("金额字段正确", (out.get("amount") or {}).get("total") == 19)

    # 密钥长度错误时必须安全返回空，而不是抛异常或返回错误明文
    os.environ["WXPAY_API_V3_KEY"] = "tooshort"
    check("密钥长度错误时返回空字典", wxpay.decrypt_resource(resource) == {})
    os.environ["WXPAY_API_V3_KEY"] = API_V3_KEY


def test_validate():
    print("\n[4] 配置自检")
    check("完整配置自检通过", wxpay.validate_config() == [], str(wxpay.validate_config()))

    os.environ["WXPAY_NOTIFY_URL"] = "http://example.com/notify?a=1"
    problems = wxpay.validate_config()
    check("能识别 http 与查询参数问题", any("https" in p for p in problems) and any("查询参数" in p for p in problems), str(problems))
    os.environ["WXPAY_NOTIFY_URL"] = "https://example.com/api/pay/notify"


if __name__ == "__main__":
    print("=" * 56)
    print("微信支付 V3 密码学逻辑离线验证")
    print("=" * 56)
    test_sign()
    test_verify()
    test_decrypt()
    test_validate()
    print("\n" + "=" * 56)
    print("全部通过：签名 / 验签 / 解密 / 自检 逻辑正确")
    print("=" * 56)

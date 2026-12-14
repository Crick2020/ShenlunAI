#!/usr/bin/env python3
"""
微信支付真实凭据连通性自检（会真实调用微信接口，但**不产生任何资金流动**）。

用途：切真实模式后，先跑这个确认「商户号 / APPID / 序列号 / 私钥 / 公钥 / 回调地址」
全部被微信接受，再去让用户真实付款。避免用户付了钱才发现签名不对。

它会：
  1. 检查环境变量是否齐全（同 /api/pay/health）
  2. 用 1 分钱金额调一次 Native 下单 → 验证签名被微信接受、返回真实 code_url
  3. 查一次该订单状态 → 验证查单接口签名同样可用

注意：会真实在微信侧创建一笔 1 分的待支付订单，不付款会自动过期，无任何扣款。

用法：
    cd backend
    PAY_MOCK=false python3 pay_preflight.py
    # Render 上可在 Shell 里执行，或本地配好同样的环境变量后执行
"""
import json
import os
import sys

os.environ.setdefault("PAY_MOCK", "false")

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import wxpay  # noqa: E402


def main():
    print("=" * 60)
    print("微信支付真实凭据连通性自检")
    print("=" * 60)

    if wxpay.is_mock():
        print("\n[中止] 当前是 mock 模式（PAY_MOCK 不是 false）。")
        print("       本脚本用于真实联调，请设置 PAY_MOCK=false 后重试。")
        return 2

    print("\n[1] 配置检查")
    problems = wxpay.validate_config()
    if problems:
        for p in problems:
            print(f"  ✗ {p}")
        print("\n配置未通过，先按 docs/prd/wechat-pay/CONFIG_GUIDE.md 补齐。")
        return 1
    print("  ✓ 配置项齐全")
    print(f"  · 商户号 mchid      = {os.getenv('WXPAY_MCHID')}")
    print(f"  · APPID            = {os.getenv('WXPAY_APPID')}")
    print(f"  · 证书序列号 serial  = {os.getenv('WXPAY_SERIAL_NO')}")
    print(f"  · 回调地址 notify    = {os.getenv('WXPAY_NOTIFY_URL')}")
    verifier = "微信支付公钥" if os.getenv("WXPAY_PLATFORM_PUBLIC_KEY_PATH") else "平台证书"
    print(f"  · 验签方式          = {verifier}")

    print("\n[2] Native 下单（1 分钱，不付款会自动过期，无扣款）")
    no = wxpay.make_out_trade_no()
    print(f"  · 测试订单号: {no}")
    r = wxpay.native_prepay(no, 1, description="连通性测试-勿支付")
    if r.get("error"):
        print(f"  ✗ 下单失败: {r['error']}")
        detail = r.get("detail") or ""
        if detail:
            print(f"    微信返回: {detail}")
        print("\n  常见原因：")
        print("   · SIGN_ERROR / 签名错误 → 私钥与证书序列号不匹配，或私钥文件不对")
        print("   · APPID_MCHID_NOT_MATCH → APPID 未绑定到该商户号")
        print("   · PARAM_ERROR / notify_url → 回调地址格式不合规")
        print("   · 401 / 无权限 → 证书序列号填错，或用了已作废的证书")
        return 1
    print(f"  ✓ 下单成功，微信已接受签名")
    print(f"  · code_url: {r.get('code_url', '')[:80]}...")
    print("    （这就是前端二维码的内容；可用微信扫一下，会看到 1 分钱支付页，不要真的付）")

    print("\n[3] 查单（验证 GET 接口签名）")
    q = wxpay.query_order(no)
    if q.get("error"):
        print(f"  ✗ 查单失败: {q['error']} | {q.get('detail', '')}")
        return 1
    print(f"  ✓ 查单成功，trade_state = {q.get('trade_state')}")

    print("\n" + "=" * 60)
    print("结论：凭据可用。可以进入真实小额支付测试了。")
    print("提醒：回调验签要用同一把公钥/证书；验签失败时系统会靠主动查单兜底补单。")
    print("=" * 60)
    return 0


if __name__ == "__main__":
    sys.exit(main())

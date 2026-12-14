/**
 * 微信支付前端服务（本轮：PC Native 扫码支付）。
 * 基于 API_BASE 调后端支付接口；提供 UA 判断、下单、轮询状态。
 */
import { API_BASE } from "../constants";

export interface CreateOrderResult {
  code: number;
  out_trade_no: string;
  code_url: string;
  amount_cents: number;
  mock: boolean;
  message?: string;
}

export interface OrderStatus {
  code: number;
  out_trade_no: string;
  status: string;
  amount_cents: number;
  score: number | null;
  grade_result: any | null;
  refund_status: string | null;
}

/**
 * 是否 PC 桌面端。
 * PC 走 Native 扫码支付；手机端当前暂未开通支付（H5 权限申请中），
 * 直接进入批改，不经过支付流程。等 H5 权限下来后再放开手机端支付。
 */
export function isDesktopUA(): boolean {
  if (typeof navigator === "undefined") return true;
  const ua = navigator.userAgent;
  return !/Android|iPhone|iPad|iPod|Mobile|Windows Phone/i.test(ua);
}

/** 是否在微信内置浏览器（当前用于将来接入 JSAPI 支付时判断，暂未使用）。 */
export function isWeChatUA(): boolean {
  if (typeof navigator === "undefined") return false;
  return /MicroMessenger/i.test(navigator.userAgent);
}

/** 创建 Native 订单，返回 code_url 供生成二维码。 */
export async function createOrder(params: {
  questionType: "SMALL" | "ESSAY";
  paperId?: string;
  questionKey?: string;
  mockGradeResult?: string;
  /** 完整批改请求体（材料/题目/答案/图片），真实模式后端异步批改用 */
  gradePayload?: Record<string, unknown>;
}): Promise<CreateOrderResult> {
  const res = await fetch(`${API_BASE}/api/pay/create-order`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  if (!res.ok) throw new Error(`下单失败 HTTP ${res.status}`);
  return res.json();
}

/** 查询订单状态（前端轮询）。 */
export async function getOrderStatus(outTradeNo: string): Promise<OrderStatus> {
  const res = await fetch(`${API_BASE}/api/pay/order/${encodeURIComponent(outTradeNo)}`);
  if (!res.ok) throw new Error(`查询订单失败 HTTP ${res.status}`);
  return res.json();
}

/** 轮询支付状态，直到进入终态或超时。 */
export async function waitForOrderTerminal(
  outTradeNo: string,
  opts: { intervalMs?: number; timeoutMs?: number } = {}
): Promise<OrderStatus> {
  const interval = opts.intervalMs ?? 1500;
  const timeout = opts.timeoutMs ?? 300000; // 5 分钟
  const start = Date.now();
  const terminal = new Set(["COMPLETED", "REFUNDED", "REFUND_FAILED", "PAY_FAILED", "CLOSED"]);
  while (Date.now() - start < timeout) {
    const s = await getOrderStatus(outTradeNo);
    if (terminal.has(s.status)) return s;
    await new Promise((r) => setTimeout(r, interval));
  }
  return getOrderStatus(outTradeNo);
}

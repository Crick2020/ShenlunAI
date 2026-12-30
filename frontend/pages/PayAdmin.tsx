import React, { useEffect, useState } from 'react';
import { API_BASE } from '../constants';

/**
 * 微信支付运营查询页（只读）。
 * 入口：https://<站点>/?admin=pay
 * 鉴权：服务端环境变量 PAY_ADMIN_TOKEN，首次进入时输入，保存在 localStorage。
 */

const TOKEN_KEY = 'pay_admin_token';

const TRADE_STATE_LABEL: Record<string, { text: string; cls: string }> = {
  SUCCESS: { text: '支付成功', cls: 'bg-green-50 text-green-700 border-green-200' },
  NOTPAY: { text: '未支付', cls: 'bg-gray-50 text-gray-600 border-gray-200' },
  CLOSED: { text: '已关闭', cls: 'bg-gray-50 text-gray-600 border-gray-200' },
  REFUND: { text: '已退款', cls: 'bg-amber-50 text-amber-700 border-amber-200' },
  USERPAYING: { text: '支付中', cls: 'bg-blue-50 text-blue-700 border-blue-200' },
  PAYERROR: { text: '支付失败', cls: 'bg-red-50 text-red-700 border-red-200' },
  REVOKED: { text: '已撤销', cls: 'bg-gray-50 text-gray-600 border-gray-200' },
};

const ORDER_STATUS_LABEL: Record<string, string> = {
  PENDING_PAY: '待支付',
  PAID: '已支付',
  GRADING: '批改中',
  COMPLETED: '已完成',
  REFUNDING: '退款中',
  REFUNDED: '已退款',
  REFUND_FAILED: '退款失败',
  PAY_FAILED: '支付失败',
  CLOSED: '已关闭',
};

type Order = {
  out_trade_no: string;
  question_type: string;
  amount_cents: number;
  status: string;
  created_at: string;
  paid_at?: string | null;
  transaction_id?: string | null;
};

type Refund = {
  out_refund_no: string;
  out_trade_no: string;
  amount_cents: number;
  status: string;
  reason?: string;
  created_at: string;
};

type PayEvent = {
  event_type: string;
  out_trade_no?: string;
  detail?: string;
  created_at: string;
};

type QueryResult = {
  trade_state?: string;
  trade_state_desc?: string;
  transaction_id?: string | null;
  amount?: { total?: number; payer_total?: number } | null;
  success_time?: string | null;
};

function yuan(cents?: number | null) {
  if (cents == null) return '-';
  return `¥${(cents / 100).toFixed(2)}`;
}

function shortTime(s?: string | null) {
  if (!s) return '-';
  return s.replace('T', ' ').replace(/\+0800$/, '');
}

const PayAdmin: React.FC = () => {
  const [token, setToken] = useState<string>(() => localStorage.getItem(TOKEN_KEY) || '');
  const [tokenInput, setTokenInput] = useState('');
  const [authError, setAuthError] = useState('');

  const [orders, setOrders] = useState<Order[]>([]);
  const [refunds, setRefunds] = useState<Refund[]>([]);
  const [events, setEvents] = useState<PayEvent[]>([]);
  const [eventOrder, setEventOrder] = useState('');
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState('');

  const [queryNo, setQueryNo] = useState('');
  const [queryResult, setQueryResult] = useState<QueryResult | null>(null);
  const [queryLocal, setQueryLocal] = useState<any | null>(null);
  const [queryErr, setQueryErr] = useState('');
  const [querying, setQuerying] = useState(false);

  const authed = !!token;

  const call = async (path: string, useToken = true): Promise<any> => {
    const headers: Record<string, string> = {};
    if (useToken && token) headers['X-Admin-Token'] = token;
    const res = await fetch(`${API_BASE}${path}`, { headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const m = data?.message || `请求失败（${res.status}）`;
      const err: any = new Error(m);
      err.status = res.status;
      throw err;
    }
    return data;
  };

  const loadAll = async () => {
    if (!authed) return;
    setLoading(true);
    setMsg('');
    try {
      const [o, r] = await Promise.all([
        call('/api/pay/orders?limit=100'),
        call('/api/pay/refunds?limit=100'),
      ]);
      setOrders(o.orders || []);
      setRefunds(r.refunds || []);
      setAuthError('');
    } catch (e: any) {
      if (e.status === 403) setAuthError(e.message);
      else setMsg(e.message || '加载失败');
    } finally {
      setLoading(false);
    }
  };

  const loadEvents = async (no: string) => {
    setEventOrder(no);
    try {
      const d = await call(`/api/pay/events?out_trade_no=${encodeURIComponent(no)}&limit=200`);
      setEvents(d.events || []);
    } catch (e: any) {
      setEvents([]);
      if (e.status === 403) setAuthError(e.message);
    }
  };

  useEffect(() => {
    if (authed) void loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authed]);

  const saveToken = () => {
    const t = tokenInput.trim();
    if (!t) return;
    localStorage.setItem(TOKEN_KEY, t);
    setToken(t);
    setTokenInput('');
    setAuthError('');
  };

  const clearToken = () => {
    localStorage.removeItem(TOKEN_KEY);
    setToken('');
    setOrders([]);
    setRefunds([]);
    setEvents([]);
  };

  const doQuery = async () => {
    const no = queryNo.trim();
    if (!no) return;
    setQuerying(true);
    setQueryErr('');
    setQueryResult(null);
    setQueryLocal(null);
    try {
      // 1) 微信侧真实状态（权威）
      const wx = await call(`/api/pay/query/${encodeURIComponent(no)}`);
      setQueryResult(wx);
    } catch (e: any) {
      if (e.status === 403) setAuthError(e.message);
      else setQueryErr(e.message || '微信查单失败');
    }
    try {
      // 2) 本地订单状态（可能因重启丢失）
      const local = await call(`/api/pay/order/${encodeURIComponent(no)}`, false);
      setQueryLocal(local);
    } catch {
      setQueryLocal({ notFound: true });
    } finally {
      setQuerying(false);
    }
  };

  const chip = (state?: string) => {
    const s = TRADE_STATE_LABEL[state || ''] || { text: state || '-', cls: 'bg-gray-50 text-gray-600 border-gray-200' };
    return (
      <span className={`inline-block px-2 py-0.5 rounded-md border text-xs font-bold ${s.cls}`}>{s.text}</span>
    );
  };

  return (
    <div className="min-h-screen bg-gray-50 p-4 md:p-8">
      <div className="max-w-5xl mx-auto">
        <div className="flex items-center justify-between mb-6">
          <div>
            <h1 className="text-xl md:text-2xl font-bold text-[#1d1d1f]">微信支付 · 运营查询</h1>
            <p className="text-xs text-[#86868b] mt-1">只读查询：订单 / 退款 / 事件 / 微信侧真实状态</p>
          </div>
          {authed && (
            <button onClick={clearToken} className="text-xs text-[#86868b] hover:text-[#1d1d1f] underline">
              清除令牌
            </button>
          )}
        </div>

        {!authed ? (
          <div className="bg-white rounded-2xl border border-black/[0.06] p-6 max-w-md">
            <p className="text-sm font-bold text-[#1d1d1f] mb-2">输入运维令牌</p>
            <p className="text-xs text-[#86868b] mb-4 leading-relaxed">
              对应服务端环境变量 <code className="bg-gray-100 px-1 rounded">PAY_ADMIN_TOKEN</code>。
              令牌只保存在本机浏览器。
            </p>
            <div className="flex gap-2">
              <input
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && saveToken()}
                placeholder="粘贴 PAY_ADMIN_TOKEN"
                className="flex-1 px-3 py-2 rounded-xl border border-black/10 text-sm outline-none focus:border-[#0071e3]"
              />
              <button
                onClick={saveToken}
                className="px-4 py-2 rounded-xl bg-[#0071e3] text-white text-sm font-bold hover:opacity-95"
              >
                进入
              </button>
            </div>
            {authError && <p className="text-xs text-red-600 mt-3">{authError}</p>}
          </div>
        ) : (
          <>
            {authError && (
              <div className="mb-4 bg-red-50 border border-red-200 text-red-700 text-sm rounded-xl px-4 py-3">
                {authError}
              </div>
            )}

            {/* 查单 */}
            <section className="bg-white rounded-2xl border border-black/[0.06] p-5 mb-5">
              <h2 className="text-sm font-bold text-[#1d1d1f] mb-3">按商户订单号查单（以微信侧为准）</h2>
              <div className="flex flex-wrap gap-2">
                <input
                  value={queryNo}
                  onChange={(e) => setQueryNo(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && doQuery()}
                  placeholder="例如 202612151258582f8ba2e716"
                  className="flex-1 min-w-[260px] px-3 py-2 rounded-xl border border-black/10 text-sm font-mono outline-none focus:border-[#0071e3]"
                />
                <button
                  onClick={doQuery}
                  disabled={querying}
                  className="px-4 py-2 rounded-xl bg-[#07c160] text-white text-sm font-bold disabled:opacity-50"
                >
                  {querying ? '查询中…' : '查单'}
                </button>
              </div>

              {queryErr && <p className="text-xs text-red-600 mt-3">{queryErr}</p>}

              {queryResult && (
                <div className="mt-4 grid gap-2 text-sm">
                  <div className="flex items-center gap-2">
                    <span className="text-[#86868b] w-28 shrink-0">微信侧状态</span>
                    {chip(queryResult.trade_state)}
                    <span className="text-xs text-[#86868b]">{queryResult.trade_state_desc || ''}</span>
                  </div>
                  <div className="flex gap-2">
                    <span className="text-[#86868b] w-28 shrink-0">微信支付单号</span>
                    <span className="font-mono text-xs break-all">{queryResult.transaction_id || '（无）'}</span>
                  </div>
                  <div className="flex gap-2">
                    <span className="text-[#86868b] w-28 shrink-0">实付金额</span>
                    <span>{yuan(queryResult.amount?.payer_total ?? queryResult.amount?.total)}</span>
                  </div>
                  <div className="flex gap-2">
                    <span className="text-[#86868b] w-28 shrink-0">支付成功时间</span>
                    <span>{queryResult.success_time ? shortTime(queryResult.success_time) : '（未支付）'}</span>
                  </div>
                  {queryResult.trade_state !== 'SUCCESS' && (
                    <p className="text-xs text-[#86868b] mt-1">
                      未出现「支付成功」即说明这笔没有完成付款（CLOSED 通常是我们下单时 15 分钟有效期已过）。
                    </p>
                  )}
                </div>
              )}

              {queryLocal && (
                <div className="mt-4 pt-4 border-t border-black/[0.06] text-xs text-[#86868b]">
                  {queryLocal.notFound ? (
                    '本地订单表中无此订单（可能是未配置持久化，服务重启后已清空）'
                  ) : (
                    <span>
                      本地订单：{ORDER_STATUS_LABEL[queryLocal.status] || queryLocal.status} ·{' '}
                      {yuan(queryLocal.amount_cents)} · 评分 {queryLocal.score ?? '-'}
                    </span>
                  )}
                </div>
              )}
            </section>

            {/* 订单列表 */}
            <section className="bg-white rounded-2xl border border-black/[0.06] p-5 mb-5">
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-sm font-bold text-[#1d1d1f]">最近订单（{orders.length}）</h2>
                <button onClick={loadAll} disabled={loading} className="text-xs text-[#0071e3] font-bold disabled:opacity-50">
                  {loading ? '刷新中…' : '刷新'}
                </button>
              </div>
              {msg && <p className="text-xs text-red-600 mb-2">{msg}</p>}
              {orders.length === 0 ? (
                <p className="text-xs text-[#86868b]">暂无订单（未配置 PAY_DB_PATH 时，服务重启会清空）</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-left text-[#86868b] border-b border-black/[0.06]">
                        <th className="py-2 pr-3">下单时间</th>
                        <th className="py-2 pr-3">商户订单号</th>
                        <th className="py-2 pr-3">题型</th>
                        <th className="py-2 pr-3">金额</th>
                        <th className="py-2 pr-3">本地状态</th>
                        <th className="py-2">操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {orders.map((o) => (
                        <tr key={o.out_trade_no} className="border-b border-black/[0.04]">
                          <td className="py-2 pr-3 whitespace-nowrap">{shortTime(o.created_at)}</td>
                          <td className="py-2 pr-3 font-mono">{o.out_trade_no}</td>
                          <td className="py-2 pr-3">{o.question_type === 'SMALL' ? '小题' : '大作文'}</td>
                          <td className="py-2 pr-3 whitespace-nowrap">{yuan(o.amount_cents)}</td>
                          <td className="py-2 pr-3 whitespace-nowrap">
                            {ORDER_STATUS_LABEL[o.status] || o.status}
                          </td>
                          <td className="py-2 whitespace-nowrap">
                            <button onClick={() => loadEvents(o.out_trade_no)} className="text-[#0071e3] font-bold mr-3">
                              事件
                            </button>
                            <button
                              onClick={() => { setQueryNo(o.out_trade_no); void doQuery(); }}
                              className="text-[#07c160] font-bold"
                            >
                              查单
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {/* 事件 */}
            {eventOrder && (
              <section className="bg-white rounded-2xl border border-black/[0.06] p-5 mb-5">
                <div className="flex items-center justify-between mb-3">
                  <h2 className="text-sm font-bold text-[#1d1d1f]">
                    事件链 <span className="font-mono font-normal text-xs text-[#86868b]">{eventOrder}</span>
                  </h2>
                  <button onClick={() => { setEventOrder(''); setEvents([]); }} className="text-xs text-[#86868b] underline">
                    收起
                  </button>
                </div>
                {events.length === 0 ? (
                  <p className="text-xs text-[#86868b]">无事件记录</p>
                ) : (
                  <ul className="space-y-2">
                    {events.map((e, i) => (
                      <li key={i} className="text-xs flex gap-3">
                        <span className="text-[#86868b] whitespace-nowrap">{shortTime(e.created_at)}</span>
                        <span className="font-bold text-[#1d1d1f]">{e.event_type}</span>
                        <span className="text-[#86868b] break-all">{e.detail}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}

            {/* 退款 */}
            <section className="bg-white rounded-2xl border border-black/[0.06] p-5">
              <h2 className="text-sm font-bold text-[#1d1d1f] mb-3">退款记录（{refunds.length}）</h2>
              {refunds.length === 0 ? (
                <p className="text-xs text-[#86868b]">暂无退款</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-left text-[#86868b] border-b border-black/[0.06]">
                        <th className="py-2 pr-3">时间</th>
                        <th className="py-2 pr-3">退款单号</th>
                        <th className="py-2 pr-3">商户订单号</th>
                        <th className="py-2 pr-3">金额</th>
                        <th className="py-2 pr-3">状态</th>
                        <th className="py-2">原因</th>
                      </tr>
                    </thead>
                    <tbody>
                      {refunds.map((r) => (
                        <tr key={r.out_refund_no} className="border-b border-black/[0.04]">
                          <td className="py-2 pr-3 whitespace-nowrap">{shortTime(r.created_at)}</td>
                          <td className="py-2 pr-3 font-mono">{r.out_refund_no}</td>
                          <td className="py-2 pr-3 font-mono">{r.out_trade_no}</td>
                          <td className="py-2 pr-3 whitespace-nowrap">{yuan(r.amount_cents)}</td>
                          <td className="py-2 pr-3">{r.status}</td>
                          <td className="py-2 text-[#86868b]">{r.reason || '-'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  );
};

export default PayAdmin;

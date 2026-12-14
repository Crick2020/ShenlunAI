import React, { useState, useEffect, useRef } from 'react';
import { App as CapacitorApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import Navbar from './components/Navbar';
import Home from './pages/Home';
import ExamDetail from './pages/ExamDetail';
import Report from './pages/Report';
import Profile from './pages/Profile';
import DailyReader from './pages/DailyReader';
import PaymentModal from './components/PaymentModal';
import PrivacyConsentModal from './components/PrivacyConsentModal';
import { Paper, User, Question, HistoryRecord, GradingResult } from './types';
import { API_BASE } from './constants';
import { geminiService } from './services/geminiService';
import { isDesktopUA } from './services/paymentService';
import { inferQuestionCategory } from './utils/questionCategory';
import { track } from './services/analytics';
import { getFeaturedEntry } from './services/dailyService';
import {
  getPrivacyConsentStatus,
  grantPrivacyConsent,
  requiresPrivacyConsent,
} from './services/umengAndroid';

/** 隐私授权弹窗只在 Android App 内展示；网页端直接跳过，避免首次访问被弹窗拦住 */
const NEEDS_PRIVACY_MODAL = requiresPrivacyConsent();

/**
 * 试卷列表缓存按后端地址分键，避免「连本地后端」却仍读到上次缓存的线上列表（无事业单位）。
 * 旧键 shenlun_papers_v3 不再读取，首次加载会重新拉取。
 */
const LS_PAPERS_LIST = `shenlun_papers_v6_${encodeURIComponent(API_BASE)}`;
/**
 * 试卷详情 localStorage：须带版本号。仅改 backend JSON 时用户浏览器可能仍用旧缓存（含已删的 OCR 占位），
 * bump 版本号可全员失效旧缓存；启动时也会清掉旧前缀键。
 */
const LS_PAPER_DETAIL_PREFIX = `shenlun_pd_v81_${encodeURIComponent(API_BASE)}_`;
const MAX_CACHED_DETAILS = 30;
const USE_BUNDLED_PAPERS = import.meta.env.VITE_BUNDLED_PAPERS === 'true';
const BUNDLED_PAPER_BASE = new URL('papers/', document.baseURI).toString();

async function fetchJsonWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs = 20000
): Promise<any> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    if (!response.ok) {
      throw new Error(`请求失败: ${response.status}`);
    }
    return await response.json();
  } finally {
    window.clearTimeout(timeout);
  }
}

function normalizePaperList(data: unknown): Paper[] {
  return (Array.isArray(data) ? data : []).map((paper: any) => ({
    ...paper,
    region: paper.region === '国家' ? '国考' : paper.region,
  }));
}

function removeLegacyPaperDetailCaches() {
  try {
    const toRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      if (k.startsWith('shenlun_pd_') && !k.startsWith(LS_PAPER_DETAIL_PREFIX)) {
        toRemove.push(k);
      }
    }
    toRemove.forEach((key) => localStorage.removeItem(key));
  } catch {
    /* ignore */
  }
}
removeLegacyPaperDetailCaches();

function readCachedList(): Paper[] {
  try {
    const raw = localStorage.getItem(LS_PAPERS_LIST);
    return raw ? JSON.parse(raw) : [];
  } catch { return []; }
}

function writeCachedList(papers: Paper[]) {
  try { localStorage.setItem(LS_PAPERS_LIST, JSON.stringify(papers)); } catch {}
}

function readCachedDetail(id: string): Paper | null {
  try {
    const raw = localStorage.getItem(LS_PAPER_DETAIL_PREFIX + id);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

function writeCachedDetail(id: string, paper: Paper) {
  try {
    localStorage.setItem(LS_PAPER_DETAIL_PREFIX + id, JSON.stringify(paper));
    evictOldDetails();
  } catch {}
}

function evictOldDetails() {
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(LS_PAPER_DETAIL_PREFIX)) keys.push(k);
    }
    if (keys.length > MAX_CACHED_DETAILS) {
      keys.sort();
      const toRemove = keys.slice(0, keys.length - MAX_CACHED_DETAILS);
      toRemove.forEach(k => localStorage.removeItem(k));
    }
  } catch {}
}

const cachedList = readCachedList();

if (import.meta.env.DEV) {
  console.log('[API] 当前后端地址 API_BASE =', API_BASE);
  if (String(API_BASE).includes('onrender.com')) {
    console.warn(
      '[API] 开发环境仍指向线上 Render。若要在本地看事业单位试卷，请在 frontend/.env.development 设置 VITE_API_BASE=http://localhost:8000 后重启 npm run dev'
    );
  }
}

/**
 * 切换页面时强制回到顶部。
 * SPA 不更换 document，Android WebView 会保留上一页的 scrollY；返回首页后
 * 若不显式归零，页面会停在原来滑到的位置。用 rAF 再兜一次，确保新页面
 * DOM 渲染完成（高度变化会 clamp 滚动值）之后仍是 0。
 */
function scrollToTop() {
  const reset = () => {
    try {
      window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
    } catch {
      window.scrollTo(0, 0);
    }
    // 部分 Android WebView 对 scrollTo 的 options 形式支持不完整
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
  };
  reset();
  requestAnimationFrame(reset);
}

/**
 * 从试卷详情返回列表时恢复到进入前的位置。
 * 列表页重新挂载后高度可能略有变化（图片/筛选区），用两次 rAF 再校正一次。
 */
function restoreScrollTo(y: number) {
  const apply = () => {
    try {
      window.scrollTo({ top: y, left: 0, behavior: 'auto' });
    } catch {
      window.scrollTo(0, y);
    }
    document.documentElement.scrollTop = y;
    document.body.scrollTop = y;
  };
  apply();
  requestAnimationFrame(() => {
    apply();
    requestAnimationFrame(apply);
  });
  // 列表图片 / 字体加载后高度可能再变一次，补一次延迟校正
  window.setTimeout(apply, 160);
}

const App: React.FC = () => {
  const [currentPage, setCurrentPage] = useState<string>('home');
  const [selectedDaily, setSelectedDaily] = useState<string | null>(null);
  const [selectedPaper, setSelectedPaper] = useState<Paper | null>(null);
  const [selectedRecord, setSelectedRecord] = useState<HistoryRecord | null>(null);
  /** 从批改结果页返回到试卷详情页时置为 true，用于手机端默认显示「问题」tab */
  const [backFromReportToExam, setBackFromReportToExam] = useState(false);
  const [filters, setFilters] = useState({ type: '公务员', region: '国考' });
  const [user, setUser] = useState<User | null>({
    id: 'u-guest',
    nickname: '申论学习者',
    avatar: 'https://picsum.photos/100/100?random=1'
  });
  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState(false);
  const [isGrading, setIsGrading] = useState(false);
  const [isLoadingPaper, setIsLoadingPaper] = useState(false);
  const [history, setHistory] = useState<HistoryRecord[]>([]);
  const [privacyReady, setPrivacyReady] = useState(!NEEDS_PRIVACY_MODAL);
  const [privacyAccepted, setPrivacyAccepted] = useState(!NEEDS_PRIVACY_MODAL);

  const [papers, setPapers] = useState<Paper[]>(cachedList);
  const [isPapersLoading, setIsPapersLoading] = useState(cachedList.length === 0);

  const paperDetailMemCache = useRef<Map<string, Paper>>(new Map());
  /** 进入试卷详情前的列表滚动位置；返回列表时据此还原 */
  const listScrollYRef = useRef<number | null>(null);
  /** 上一次所在的页面，用于区分「从试卷详情返回」与其它切页 */
  const prevPageRef = useRef<string>('home');

  // 禁止浏览器在 popstate 时自动恢复旧滚动位置（否则返回后又跳回底部）
  useEffect(() => {
    if ('scrollRestoration' in window.history) {
      window.history.scrollRestoration = 'manual';
    }
  }, []);

  // 切页滚动策略：试卷详情返回列表 → 还原进入前的位置；其它切页 → 回到最顶部
  useEffect(() => {
    const from = prevPageRef.current;
    prevPageRef.current = currentPage;
    if (currentPage === 'home' && from === 'exam' && listScrollYRef.current != null) {
      const y = listScrollYRef.current;
      listScrollYRef.current = null;
      restoreScrollTo(y);
      return;
    }
    scrollToTop();
  }, [currentPage, selectedDaily]);

  const [pendingGrading, setPendingGrading] = useState<{
    question: Question;
    answer: string;
    images?: string[];
  } | null>(null);
  /** 支付下单时一并存进订单的批改请求体（真实模式后端异步批改用） */
  const [pendingGradePayload, setPendingGradePayload] = useState<Record<string, unknown> | undefined>(undefined);
  /** 每次点击「批改」时冻结的作答快照，确保提交到后端的一定是本次上传的答案（避免误用旧会话/旧答案） */
  const pendingGradingSnapshotRef = useRef<{
    question: Question;
    answer: string;
    images?: string[];
  } | null>(null);

  useEffect(() => {
    const savedHistory = localStorage.getItem('history');
    if (savedHistory) setHistory(JSON.parse(savedHistory));
  }, []);

  useEffect(() => {
    // 网页端不展示隐私弹窗、不读取/写入授权状态，直接进入应用
    if (!NEEDS_PRIVACY_MODAL) return;
    let cancelled = false;

    const loadPrivacyConsent = async () => {
      let accepted = false;
      try {
        accepted = await getPrivacyConsentStatus();
        if (accepted) {
          await grantPrivacyConsent();
        }
      } catch (error) {
        console.error('读取隐私授权状态失败:', error);
      } finally {
        if (!cancelled) {
          setPrivacyAccepted(accepted);
          setPrivacyReady(true);
        }
      }
    };

    void loadPrivacyConsent();
    return () => {
      cancelled = true;
    };
  }, []);

  /** 常规 pushState 用的 URL：去掉 daily 参数，避免把阅读页状态带进其它页面 */
  const getUrl = () => {
    const u = new URL(window.location.href);
    u.searchParams.delete('daily');
    return u.pathname + u.search;
  };

  /** 阅读页 URL：保留 ?daily=<slug>，刷新与分享可恢复 */
  const dailyUrl = (slug: string) => {
    const u = new URL(window.location.href);
    u.searchParams.set('daily', slug);
    return u.pathname + u.search;
  };

  const openDaily = (slug: string, replace = false) => {
    setSelectedDaily(slug);
    setCurrentPage('daily');
    const state = { page: 'daily', daily: slug };
    if (replace) window.history.replaceState(state, '', dailyUrl(slug));
    else window.history.pushState(state, '', dailyUrl(slug));
  };

  const closeDaily = () => {
    setSelectedDaily(null);
    setCurrentPage('home');
    window.history.replaceState({ page: 'home' }, '', getUrl());
  };

  // 同步地址栏与页面状态，并响应手机物理返回键/手势（保证每次进子页都 pushState，返回时回到上一页而非退出网站）
  useEffect(() => {
    const url = getUrl();
    if (currentPage === 'home' && !window.history.state?.page) {
      window.history.replaceState({ page: 'home' }, '', url);
    }
  }, []);

  /** 深链 ?daily=<slug>：照抄 ?paper= 的模式，但保留参数以便刷新/分享恢复 */
  useEffect(() => {
    const daily = new URLSearchParams(window.location.search).get('daily');
    if (!daily) return;
    setSelectedDaily(daily);
    setCurrentPage('daily');
    window.history.replaceState(
      { page: 'daily', daily },
      '',
      window.location.pathname + window.location.search
    );
  }, []);

  useEffect(() => {
    const handlePopState = (e: PopStateEvent) => {
      const page = (e.state?.page as string) || 'home';
      setCurrentPage(page);
      if (page === 'home') {
        setSelectedPaper(null);
        setSelectedRecord(null);
        setSelectedDaily(null);
        setBackFromReportToExam(false);
      } else if (page === 'daily') {
        const slug = (e.state?.daily as string) || new URLSearchParams(window.location.search).get('daily');
        if (slug) {
          setSelectedDaily(slug);
          setCurrentPage('daily');
        }
      } else if (page === 'exam') {
        setBackFromReportToExam(true);
      } else if (page === 'profile') {
        setSelectedRecord(null);
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;

    let disposed = false;
    let listener: { remove: () => Promise<void> } | undefined;

    void CapacitorApp.addListener('backButton', ({ canGoBack }) => {
      if (isPaymentModalOpen) {
        setIsPaymentModalOpen(false);
        return;
      }
      if (isGrading) return;

      // 首页返回只把 App 放到后台，不在内容页直接结束应用。
      if (currentPage === 'home') {
        void CapacitorApp.minimizeApp();
        return;
      }

      // 阅读页不依赖 WebView 历史，显式回首页
      if (currentPage === 'daily') {
        setSelectedDaily(null);
        setCurrentPage('home');
        window.history.replaceState({ page: 'home' }, '', getUrl());
        return;
      }

      if (canGoBack) {
        window.history.back();
        return;
      }

      // fallback：极少数 WebView 未记录 pushState 时，按页面关系显式返回。
      if (currentPage === 'report') {
        if (window.history.state?.from === 'exam' && selectedPaper) {
          setBackFromReportToExam(true);
          setSelectedRecord(null);
          setCurrentPage('exam');
          window.history.replaceState({ page: 'exam' }, '', getUrl());
        } else {
          setSelectedRecord(null);
          setCurrentPage('profile');
          window.history.replaceState({ page: 'profile' }, '', getUrl());
        }
        return;
      }

      if (currentPage === 'exam') {
        setSelectedPaper(null);
        setBackFromReportToExam(false);
        setCurrentPage('home');
        window.history.replaceState({ page: 'home' }, '', getUrl());
        return;
      }

      if (currentPage === 'profile') {
        setCurrentPage('home');
        window.history.replaceState({ page: 'home' }, '', getUrl());
        return;
      }

      void CapacitorApp.minimizeApp();
    }).then((handle) => {
      if (disposed) {
        void handle.remove();
      } else {
        listener = handle;
      }
    });

    return () => {
      disposed = true;
      if (listener) void listener.remove();
    };
  }, [
    currentPage,
    isGrading,
    isPaymentModalOpen,
    selectedPaper,
    backFromReportToExam,
  ]);

  useEffect(() => {
    if (!privacyAccepted) return;
    let cancelled = false;

    const applyPapers = (data: unknown) => {
      if (cancelled) return;
      const mappedData = normalizePaperList(data);
      if (mappedData.length === 0) return;
      setPapers(mappedData);
      setIsPapersLoading(false);
      writeCachedList(mappedData);
    };

    const loadPapers = async () => {
      // Android builds include the paper index and details, so the list is available
      // immediately even when Render is cold-starting or the mobile network is weak.
      if (USE_BUNDLED_PAPERS) {
        try {
          const bundledList = await fetchJsonWithTimeout(
            `${BUNDLED_PAPER_BASE}index.json`,
            { cache: 'force-cache' },
            5000
          );
          applyPapers(bundledList);
        } catch (error) {
          console.error('加载内置试卷列表失败:', error);
        }
      }

      try {
        const remoteList = await fetchJsonWithTimeout(
          `${API_BASE}/api/list`,
          { cache: 'no-cache' },
          20000
        );
        applyPapers(remoteList);
      } catch (error) {
        console.error('加载在线试卷列表失败:', error);
      } finally {
        if (!cancelled) setIsPapersLoading(false);
      }
    };

    void loadPapers();
    return () => {
      cancelled = true;
    };
  }, [privacyAccepted]);

  // 会话开始埋点（每次打开页面触发，用于 DAU / 留存统计）
  useEffect(() => {
    if (!privacyAccepted) return;
    track.userSessionStart();
  }, [privacyAccepted]);

  // 页面浏览埋点
  useEffect(() => {
    if (!privacyAccepted) return;
    const page = currentPage as 'home' | 'exam' | 'report' | 'profile' | 'daily';
    if (['home', 'exam', 'report', 'profile', 'daily'].includes(currentPage)) {
      track.pageView(page);
    }
  }, [currentPage, privacyAccepted]);

  const handlePrivacyAgree = async () => {
    try {
      await grantPrivacyConsent();
    } catch (error) {
      console.error('初始化隐私授权失败:', error);
    }
    setPrivacyAccepted(true);
  };

  const handlePrivacyDisagree = () => {
    if (Capacitor.isNativePlatform()) {
      void CapacitorApp.exitApp();
    } else {
      alert('需要同意个人信息保护指引后才能使用爱学申论。');
    }
  };

  const handleLogout = () => {
    setUser(null);
    setHistory([]);
    localStorage.removeItem('history');
    setSelectedDaily(null);
    setCurrentPage('home');
  };

  const inflightPrefetches = useRef<Set<string>>(new Set());

  const prefetchPaper = (paperId: string) => {
    if (USE_BUNDLED_PAPERS) return;
    if (paperDetailMemCache.current.has(paperId)) return;
    if (inflightPrefetches.current.has(paperId)) return;
    const lsHit = readCachedDetail(paperId);
    if (lsHit) {
      paperDetailMemCache.current.set(paperId, lsHit);
      return;
    }
    inflightPrefetches.current.add(paperId);
    fetch(`${API_BASE}/api/paper?id=${paperId}`)
      .then(res => res.ok ? res.json() : null)
      .then(data => {
        if (data) {
          paperDetailMemCache.current.set(paperId, data);
          writeCachedDetail(paperId, data);
        }
      })
      .catch(() => {})
      .finally(() => inflightPrefetches.current.delete(paperId));
  };

  const goToExam = () => {
    setBackFromReportToExam(false);
    setCurrentPage('exam');
    window.history.pushState({ page: 'exam' }, '', getUrl());
  };

  const handleSelectPaper = async (summaryPaper: Paper) => {
    // 在点击瞬间记录列表位置，返回时还原（异步加载详情不会影响这个值）
    listScrollYRef.current = window.scrollY;
    const memHit = paperDetailMemCache.current.get(summaryPaper.id);
    if (memHit) {
      setSelectedPaper(memHit);
      goToExam();
      return;
    }

    if (!USE_BUNDLED_PAPERS) {
      const lsHit = readCachedDetail(summaryPaper.id);
      if (lsHit) {
        paperDetailMemCache.current.set(summaryPaper.id, lsHit);
        setSelectedPaper(lsHit);
        goToExam();
        return;
      }
    }

    setIsLoadingPaper(true);
    try {
      let fullPaperData: Paper | null = null;

      if (USE_BUNDLED_PAPERS) {
        try {
          fullPaperData = await fetchJsonWithTimeout(
            `${BUNDLED_PAPER_BASE}${encodeURIComponent(summaryPaper.id)}.json`,
            { cache: 'force-cache' },
            5000
          );
        } catch (error) {
          console.warn('内置试卷未找到，回退到在线接口:', error);
        }
      }

      if (!fullPaperData) {
        fullPaperData = await fetchJsonWithTimeout(
          `${API_BASE}/api/paper?id=${encodeURIComponent(summaryPaper.id)}`,
          {},
          20000
        );
      }

      if (!fullPaperData) {
        throw new Error('试卷数据为空');
      }

      paperDetailMemCache.current.set(summaryPaper.id, fullPaperData);
      writeCachedDetail(summaryPaper.id, fullPaperData);

      setSelectedPaper(fullPaperData);
      goToExam();
    } catch (error) {
      console.error(error);
      alert(`无法打开试卷：${summaryPaper.name}\n请检查后端 data 文件夹里有没有对应的 JSON 文件。`);
    } finally {
      setIsLoadingPaper(false);
    }
  };

  /** 地址栏 ?paper=试卷id 时自动打开该卷；同步从地址栏去掉 paper，避免刷新仍带参数而重复进入同一卷 */
  useEffect(() => {
    if (isPapersLoading) return;
    const params = new URLSearchParams(window.location.search);
    const paperId = params.get('paper');
    if (!paperId) return;
    const summary = papers.find((p) => p.id === paperId);
    if (!summary) return;
    params.delete('paper');
    const qs = params.toString();
    window.history.replaceState(
      window.history.state ?? { page: 'home' },
      '',
      window.location.pathname + (qs ? `?${qs}` : '')
    );
    void handleSelectPaper(summary);
  }, [isPapersLoading, papers]);

  const startGradingProcess = (question: Question, answer: string, images?: string[]) => {
    if (!answer.trim() && (!images || images.length === 0)) {
      alert('请先填写您的作答内容或上传答案图片');
      return;
    }
    const snapshot = { question, answer, images };
    setPendingGrading(snapshot);
    pendingGradingSnapshotRef.current = snapshot;
    // 构造完整批改请求体，随下单存进订单，供真实模式后端异步批改使用
    setPendingGradePayload(selectedPaper
      ? geminiService.buildGradePayload(selectedPaper.id, selectedPaper.materials, question, answer, images)
      : undefined);

    // 手机端 UA 暂未开通支付（H5 权限申请中）：跳过支付，直接批改。
    // 等 H5 权限下来后，去掉这个分支即可让手机端走支付流程。
    if (!isDesktopUA()) {
      void executeGrading();
      return;
    }

    setIsPaymentModalOpen(true);
  };

  // 支付成功后由后端异步批改产出的报告；提供时前端不再重复调用 /api/grade
  const paidReportRef = useRef<any>(null);

  const handlePaidReport = (gradeResult: any) => {
    paidReportRef.current = gradeResult;
    executeGrading();
  };

  const executeGrading = async () => {
    const snapshot = pendingGradingSnapshotRef.current;
    if (!snapshot || !selectedPaper) return;
    
    setIsPaymentModalOpen(false);
    setIsGrading(true);

    try {
      // 优先使用后端支付链路产出的报告（权威来源），避免重复批改
      const rawResult: any = paidReportRef.current
        ? paidReportRef.current
        : await geminiService.gradeEssay(
            selectedPaper.id,
            selectedPaper.materials,
            snapshot.question,
            snapshot.answer,
            snapshot.images
          );
      paidReportRef.current = null;

      // 后端现在直接返回 Markdown 正文（content/modelRawOutput），前端仅展示该内容
      const mainContent = (rawResult?.content ?? rawResult?.modelRawOutput ?? '').trim();
      // 无 Gemini 返回内容（如后端未配置或报错占位）时不进入批改页，避免展示模拟/空白
      if (!mainContent) {
        track.gradingResult(selectedPaper, { id: snapshot.question.id, title: snapshot.question.title, type: snapshot.question.type }, 'fail', 'no content', {
          answerPreview: snapshot.answer,
        });
        alert('服务器忙，请稍后再试');
        return;
      }
      const normalizedResult: GradingResult = {
        score: rawResult?.score ?? 0,
        maxScore: rawResult?.maxScore ?? (snapshot.question.maxScore || 100),
        radarData: rawResult?.radarData ?? {
          points: 80,
          logic: 80,
          language: 80,
          format: 80,
        },
        overallEvaluation: rawResult?.overallEvaluation || '',
        detailedComments: rawResult?.detailedComments ?? [],
        modelAnswer: rawResult?.modelAnswer ?? '',
        modelRawOutput: mainContent,
        perQuestion: rawResult?.perQuestion,
      };

      const newRecord: HistoryRecord = {
        id: Math.random().toString(36).substr(2, 9),
        paperName: selectedPaper.name,
        questionTitle: snapshot.question.title,
        questionCategory: inferQuestionCategory(snapshot.question),
        score: normalizedResult.score,
        timestamp: Date.now(),
        result: normalizedResult,
        userAnswer: snapshot.answer,
        rawGradingResponse: rawResult,
      };

      const updatedHistory = [newRecord, ...history];
      setHistory(updatedHistory);
      localStorage.setItem('history', JSON.stringify(updatedHistory));
      setSelectedRecord(newRecord);
      track.gradingResult(selectedPaper, { id: snapshot.question.id, title: snapshot.question.title, type: snapshot.question.type }, 'success', undefined, {
        answerPreview: snapshot.answer,
        gradingPreview: mainContent,
      });
      setCurrentPage('report');
      window.history.pushState({ page: 'report', from: 'exam' }, '', getUrl());
    } catch (error: any) {
      const msg = error?.message || String(error);
      if (snapshot) {
        track.gradingResult(selectedPaper, { id: snapshot.question.id, title: snapshot.question.title, type: snapshot.question.type }, 'fail', msg, {
          answerPreview: snapshot.answer,
        });
      }
      alert('服务器忙，请稍后再试');
      console.error(error);
    } finally {
      setIsGrading(false);
      setPendingGrading(null);
      pendingGradingSnapshotRef.current = null;
    }
  };

  return (
    <div className="min-h-screen bg-gray-50">
      {currentPage !== 'exam' && (
        <Navbar 
          onNavigate={(page) => {
            const url = getUrl();
            if (page === 'home') {
              setSelectedPaper(null);
              setSelectedRecord(null);
              setCurrentPage('home');
              window.history.replaceState({ page: 'home' }, '', url);
            } else if (page === 'profile') {
              setCurrentPage('profile');
              window.history.pushState({ page: 'profile' }, '', url);
            } else if (page === 'daily') {
              void getFeaturedEntry().then(({ entry }) => {
                if (entry) openDaily(entry.slug);
              });
            } else {
              setCurrentPage(page);
            }
          }}
        />
      )}

      <main>
        {currentPage === 'home' && (
          <Home onSelectPaper={handleSelectPaper} onOpenDaily={(s) => openDaily(s)} onPrefetchPaper={USE_BUNDLED_PAPERS ? undefined : prefetchPaper} filters={filters} setFilters={setFilters} papers={papers} isLoading={isPapersLoading} />
        )}

        {currentPage === 'daily' && selectedDaily && (
          <DailyReader
            slug={selectedDaily}
            onSelectSlug={(s) => openDaily(s, true)}
            onBack={closeDaily}
          />
        )}
        
        {currentPage === 'exam' && selectedPaper && (
          <ExamDetail
            paper={selectedPaper}
            onGrade={startGradingProcess}
            onBack={() => window.history.back()}
            fromReport={backFromReportToExam}
          />
        )}

        {currentPage === 'report' && selectedRecord && (
          <Report 
            record={selectedRecord} 
            onBack={() => window.history.back()}
          />
        )}

        {currentPage === 'profile' && (
          <Profile 
            history={history} 
            onViewRecord={(rec) => {
              setSelectedRecord(rec);
              setCurrentPage('report');
              window.history.pushState({ page: 'report', from: 'profile' }, '', getUrl());
            }} 
          />
        )}
      </main>

      {pendingGrading && (
        <PaymentModal 
          isOpen={isPaymentModalOpen} 
          type={pendingGrading.question.type}
          paperId={selectedPaper?.id}
          questionId={pendingGrading.question.id}
          gradePayload={pendingGradePayload}
          onClose={() => setIsPaymentModalOpen(false)}
          onPay={executeGrading}
          onPaid={handlePaidReport}
          onGradingStart={() => setIsGrading(true)}
          onFailed={(msg) => {
            // 支付成功但批改最终失败/已退款：收起全屏 Loading，关闭支付弹窗并提示
            setIsGrading(false);
            setIsPaymentModalOpen(false);
            alert(msg);
          }}
        />
      )}

      {/* 批改中的 Loading 动画 */}
      {isGrading && (
        <div className="fixed inset-0 bg-white/90 backdrop-blur-sm z-[200] flex flex-col items-center justify-center">
          <div className="book-container mb-8">
            <div className="book">
              <div className="book-spine"></div>
              <div className="book-page book-page-3"></div>
              <div className="book-page book-page-2"></div>
              <div className="book-page book-page-1">
                <div className="book-lines">
                  <div className="book-line"></div>
                  <div className="book-line"></div>
                  <div className="book-line"></div>
                  <div className="book-line"></div>
                  <div className="book-line"></div>
                  <div className="book-line"></div>
                  <div className="book-line"></div>
                </div>
              </div>
            </div>
          </div>
          <h2 className="text-2xl font-bold text-[#1d1d1f] mb-2">正在深度阅卷中</h2>
          <p className="text-[#86868b] text-sm animate-pulse text-center px-6">阅卷老师正在逐段精批您的答卷，请稍候...</p>
        </div>
      )}

      {/* 新增：加载试卷时的 Loading 动画 */}
      {isLoadingPaper && (
        <div className="fixed inset-0 bg-black/20 backdrop-blur-sm z-[200] flex flex-col items-center justify-center">
          <div className="bg-white p-6 rounded-2xl shadow-xl flex flex-col items-center">
            <div className="w-10 h-10 border-4 border-blue-200 border-t-blue-600 rounded-full animate-spin mb-3"></div>
            <p className="text-gray-700 font-bold">正在打开试卷...</p>
          </div>
        </div>
      )}

      {!privacyReady && (
        <div className="fixed inset-0 z-[290] flex items-center justify-center bg-white">
          <div className="w-9 h-9 rounded-full border-4 border-blue-100 border-t-[#0071e3] animate-spin" />
        </div>
      )}

      {privacyReady && !privacyAccepted && (
        <PrivacyConsentModal
          onAgree={handlePrivacyAgree}
          onDisagree={handlePrivacyDisagree}
        />
      )}
    </div>
  );
};

export default App;

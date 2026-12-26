
import React, { useState, useEffect, useRef } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import QRCode from 'qrcode';
import { QuestionType } from '../types';
import { track } from '../services/analytics';
import { createOrder, getOrderStatus, isDesktopUA } from '../services/paymentService';

const REPORT_EXAMPLE_MARKDOWN = `# 申论批改报告
**试卷**：2023年公务员多省联考《申论》题（安徽A、普通选调卷）
**题目**："给定资料4"中提到"现代让传统更亲切鲜活,传统让现代更丰富厚重",请结合你对这句话的理解,参考给定资料,联系实际,自选角度,自拟题目,写一篇议论文。(40分)

# 申论大作文深度批改与升格报告

**测评题目：** "现代让传统更亲切鲜活，传统让现代更丰富厚重"
**考试地区：** 安徽省考
**满分：** 40分
**阅卷组长：** [您的名字/资深阅卷组长]

---

### 模块一：【名师审题与材料透视】

#### 1. 破题与立意界定
*   **核心主题词：** **"传统"与"现代"的辩证统一**。
*   **核心矛盾：** 传统文化在现代社会面临的"束之高阁"与"断层"危机，以及现代科技/生活缺乏文化根基的"漂浮"感。
*   **探讨方向：** 本题探讨的是**双向赋能**。不仅要写"现代手段如何拯救传统"，更要写"传统文化如何滋养现代"。
*   **文体建议：** **政论文**。需从文化自信、文化强国的高度切入，论证二者融合的必然性与路径。

#### 2. 材料素材图谱
*   **总论点依据：** 材料4结尾段"现代让传统更亲切鲜活，传统让现代更丰富厚重……实现传统与现代的跨时空对话"。这是全文的灵魂，定下了"融合共生"的总基调。
*   **分论点1（现代赋能传统）：** 依据材料4中D市博物馆的文创开发、3D/元宇宙技术应用、短视频传播。逻辑：**现代技术与机制创新是传统文化"活"起来的助推器。**
*   **分论点2（传统滋养现代）：** 依据材料4中"传统让现代更丰富厚重"、"汲取民族智慧"、"树立文化自信"。逻辑：**传统文化是现代社会的精神内核，为现代生活提供审美与价值支撑。**
*   **分论点3（融合的路径/保障）：** 依据材料4中"博物馆+高校+企业"机制、文化创意产业联盟、全年龄段覆盖。逻辑：**通过机制创新与受众拓展，构建传统与现代融合的长效生态。**

---

### 模块二：【用户立意与骨架诊断】

#### 1. 用户文章骨架提取
*   **用户拟定标题：** 《现代科技与传统文化的交融共兴》
*   **用户总论点：** 现代科技与传统文化碰撞交融，现代让传统鲜活，传统为现代注入基因。
*   **用户分论点：**
    1. 现代科技可以让传统文化更加鲜活（侧重传播载体与经济价值）。
    2. 传统文化可以让现代科技更加厚重（侧重沉浸式体验与消费场景）。
    3. 融合共兴需要依赖持续的创新（侧重产品与市场创新）。

#### 2. ⚠️ 立意判定结论：**基本切题**
*   **优点：** 准确抓取了材料4的核心金句作为立意，逻辑框架清晰，属于稳健型写法。
*   **致命伤：** 
    1. **格局偏窄：** 过度局限于"科技"与"消费"层面，将"现代"等同于"科技"，将"厚重"等同于"消费蓝海"，缺乏政治高度（如文化自信、民族复兴、文化强国）。
    2. **深度不足：** 对"传统让现代更丰富厚重"的理解流于表面，未能触及精神慰藉、价值观传承等深层内涵。
    3. **篇幅问题：** 虽不计字数扣分，但内容密度极低，论证单薄，难以支撑40分的大作文体量。

---

### 模块三：【多维度评分】

| 维度 | 得分 | 扣分点与评价 |
| :--- | :--- | :--- |
| **立意与思想** | 12/15 | 立意准确但流于表面，未能体现"文化自信"的政治高度。 |
| **结构与逻辑** | 7/10 | 结构完整，但分论点2与分论点1的界限略有模糊，存在逻辑交叉。 |
| **内容与论证** | 6/10 | **严重扣分项**。例证单一（黑神话悟空、博物馆），缺乏理证，大段复述材料意图明显，缺乏自主思考。 |
| **语言与规范** | 3/5 | 标题平铺直叙，缺乏感染力；语言口语化，缺乏"体制内"书面表达的庄重感。 |
| **总分** | **28/40** | **等级：二类下。** 属于"保底卷"，缺乏亮点，难以进入高分档。 |

---

### 模块四：【逐段精批与升格示范】

#### 1. 标题批改
*   **原标题：** 《现代科技与传统文化的交融共兴》
*   **阅卷组长点评：** 典型的"说明文"标题，平淡如水，缺乏议论文的观点倾向和文学美感。
*   **🚀 升格神仙标题：**
    1. 《守正创新 互鉴共荣：绘就传统与现代交响的新画卷》
    2. 《以现代之"活"唤醒传统之"魂"》
    3. 《跨越时空的对话：让传统文化在现代土壤中向阳而生》

#### 2. 第一段（开头）
*   **🔍 痛点诊断：** 引题生硬，直接罗列案例，缺乏时代背景的铺垫，总论点亮出得不够惊艳。
*   **🔄 升格示范：**
    "求木之长者，必固其根本；欲流之远者，必浚其泉源。"当数字敦煌让莫高窟跨越千年实现"永生"，当博物馆文创凭借"反差萌"火爆出圈，我们看到的不仅是科技的伟力，更是传统与现代的深情相拥。**"现代让传统更亲切鲜活，传统让现代更丰富厚重"，这不仅是文化发展的时代命题，更是坚定文化自信、建设文化强国的必由之路。**

#### 3. 中间段落（本论）

*   📍 **【主体段落 1（第2段）】**：
    *   🎯 **段旨判定：** 基本合格，但"现代科技"范围窄了，应升格为"现代手段"。
    *   🔍 **论证逻辑诊断：** 缺失了"逻辑分析"环节，直接跳到了"经济价值"，显得功利。
    *   ✍️ **弱句精修：** 
        *   原句："传统文化通过现代科技这一载体，可以传播的更远、更广，走得更稳。"
        *   修改："**现代科技如同一把'金钥匙'，打破了物理空间的桎梏，让沉睡在博物馆里的文物、书写在古籍里的文字跃然屏上，实现了文化传播的破圈与重塑。**"
    *   🔄 **本段高分重塑：**
        **以现代之"变"活化传统之"形"，让文化记忆更亲切鲜活。** 文化的生命力在于传播，而传播的效力取决于载体。从D市博物馆的"手说文物"到元宇宙里的农业文明，现代科技不仅是冰冷的工具，更是连接古今的纽带。通过3D建模、虚拟现实等手段，传统文化褪去了"严肃刻板"的外衣，代之以系统化、趣味化的呈现方式。这不仅降低了大众感知文化的门槛，更在"润物细无声"中让年轻人爱上传统，实现了从"被动接受"到"主动追寻"的华丽转身。

*   📍 **【主体段落 2（第3段）】**：
    *   🎯 **段旨判定：** 逻辑混乱。本段应写"传统对现代的贡献"，用户却写成了"科技如何创造消费"。
    *   🔍 **论证逻辑诊断：** 严重跑偏。把"厚重"理解成了"消费蓝海"，这是典型的商业思维而非申论思维。
    *   ✍️ **弱句精修：** 
        *   原句："两者融和不仅仅是传播途径的变化，更意味着一片新的消费蓝海。"
        *   修改："**这种融合不仅是产业形态的重构，更是文化根脉对现代文明的深层滋养，赋予了快节奏生活以审美的留白与灵魂的归宿。**"
    *   🔄 **本段高分重塑：**
        **以传统之"根"重塑现代之"魂"，让时代发展更丰富厚重。** 现代文明虽有科技之利，若无文化之根，则易流于浮躁与空虚。传统文化所蕴含的民族智慧、审美风尚与哲学思考，恰是现代社会最宝贵的"营养剂"。正如材料中椅子演变所折射的生活方式，传统文化为现代设计提供了取之不尽的灵感源泉。当现代建筑融入汉韵元素，当流行游戏植入古建基因，现代产品便拥有了穿越时空的文化张力。这种"厚重"，不仅体现在经济效益的增长，更体现在它为现代人构建了一个精神家园，让文化自信成为最深沉、最持久的力量。

*   📍 **【主体段落 3（第4段）】**：
    *   🎯 **段旨判定：** 谈创新路径，切题。
    *   🔍 **论证逻辑诊断：** 论证空洞，缺乏对材料中"机制创新"的深度挖掘。
    *   ✍️ **弱句精修：** 
        *   原句："把传统技艺转化为现代设计，把历史符号融入日常用品……才能让传统文化有新的市场。"
        *   修改："**推动'博物馆+高校+企业'的多方联动，构建文化创意产业联盟，方能打破'信息孤岛'，实现文化资源与市场要素的精准对接。**"
    *   🔄 **本段高分重塑：**
        **以创新之"进"架起融合之"桥"，构建共生共荣的文化生态。** 传统与现代的融合并非简单的"物理相加"，而是深刻的"化学反应"。这需要我们跳出单一开发的窠臼，探索机制创新的新路径。应借鉴D市"产业联盟"的经验，整合文博单位、科研院所与市场主体的力量，形成研发、生产、销售的全链条闭环。同时，创新应坚持"守正"底色，不忘传承文化的初心，避免过度商业化导致的"水上浮萍"现象。唯有如此，创新才能既有"流量"又有"质量"，让传统文化在现代社会的土壤中扎得更深、长得更茂。

#### 4. 结尾段（结论）
*   🔍 **痛点诊断：** 结尾收束太快，力度不足，缺乏升华。
*   🔄 **升格示范：**
    "万物有所生，而独知守其根。"传统与现代并非此消彼长的对手，而是相生相成的伙伴。在全面建设社会主义现代化国家的新征程上，我们要以变应变，以新求新，让现代科技为传统文化"插翅赋能"，让传统文化为现代生活"铸魂塑形"。唯有如此，我们才能在跨时空的对话中，续写中华文明的新辉煌，让民族自信之花在时代沃土上绚丽绽放！

---

### 模块五：【标杆范文与金句积累】

#### 标杆范文：《守正创新 互鉴共荣：绘就传统与现代交响的新画卷》

"现代让传统更亲切鲜活，传统让现代更丰富厚重。"这不仅是D市博物馆文创出圈的生动注脚，更是当代中国文化发展的深刻启示。在日新月异的数字化时代，传统文化不应是尘封的记忆，现代文明也不应是无根的浮萍。唯有推动二者深度融合，在"变"与"不变"中寻找平衡，方能实现传统与现代的跨时空对话，筑牢文化自信之基。

**以现代之"变"活化传统之"形"，让文化记忆更亲切鲜活。** 传统文化若要走进现代生活，必须找到与当代语境相契合的表达方式。材料中，D市博物馆利用3D、元宇宙技术让石刻"活"起来，让农业文明"走"出来，正是运用现代科技赋能传统的典范。现代手段如同一面棱镜，折射出传统文化的多彩光芒。它打破了时空壁垒，让聋哑人通过手语感知文物，让老年人在App中共享数字红利。这种"鲜活"，源于对传播规律的精准把握，源于对全年龄段群体的温情关照。当传统文化不再是高耸的围墙，而是触手可及的文创、沉浸式的短视频，它便拥有了持久的生命力。

**以传统之"根"重塑现代之"魂"，让时代发展更丰富厚重。** 现代文明的飞速发展，离不开传统文化的深厚滋养。传统文化不仅是历史的记录，更是民族智慧的结晶。材料指出，文物记录着审美风气的嬗替与人体科学的进步，这些"不变"的形式蕴含着演变的规律。当现代设计汲取了历代名窑的雅致，当现代科技融入了神农文化的厚重，产品便不再仅仅是消费品，而是承载民族情感的文化符号。传统文化的注入，纠正了现代社会过度追求速度而忽视深度的偏差，为现代科技赋予了人文温度，为现代生活提供了精神坐标。

**以创新之"进"架起融合之"桥"，构建共生共荣的文化生态。** 传统与现代的融合，关键在于机制与产品的持续创新。D市摸索出"博物馆+高校+企业"的路子，成立文化创意产业联盟，实现了社会效益与经济效益的双丰收。这种创新，不是随波逐流的盲目跟风，而是立足使命的守正出新。我们要以变应变，积极运用新技术、新业态，推动文化资源数字化转化；更要以不变应万变，坚守传承文化的初心，让创新不至于迷失方向。只有建立起政府引导、市场运作、社会参与的长效机制，才能让传统与现代的融合从"盆景"变为"风景"。

"现代让传统更亲切鲜活，传统让现代更丰富厚重。"这是一种跨越时空的双向奔赴。在全面推进中华民族伟大复兴的征程中，我们要坚持守正创新，让传统文化在现代技术的加持下焕发新生，让现代生活在传统文化的浸润下更具底蕴。让我们携手共进，在传统与现代的交响中，绘就文化强国的壮美画卷！

#### 范文解析：
1.  **化用技巧：** 范文巧妙化用了材料4中的"博物馆+高校+企业"、"产业联盟"、"手语视频"、"石刻短视频"等具体案例，但不是生搬硬套，而是将其作为论据支撑分论点。
2.  **逻辑提升：** 将材料中的"变"与"不变"上升到哲学高度，论证了"守正"与"创新"的关系。
3.  **政治高度：** 引入了"文化自信"、"文化强国"、"民族复兴"等宏大叙事，符合安徽省考对大作文高度的要求。

#### 金句积累：
1.  **"求木之长者，必固其根本；欲流之远者，必浚其泉源。"**（适用于论证传统文化的重要性）
2.  **"不忘本来才能开辟未来，善于继承才能更好创新。"**（适用于论证守正创新的关系）
3.  **"让收藏在博物馆里的文物、陈列在广阔大地上的遗产、书写在古籍里的文字都活起来。"**（官方权威论述，直接对标本题主题）
`;

interface PaymentModalProps {
  isOpen: boolean;
  type: QuestionType;
  paperId?: string;
  questionId?: string;
  /** 下单时存进订单的完整批改请求体，真实模式后端异步批改用 */
  gradePayload?: Record<string, unknown>;
  onClose: () => void;
  onPay: () => void;
  /** 支付成功且批改完成后回传后端报告；提供时前端不再重复调用 /api/grade */
  onPaid?: (gradeResult: any) => void;
  /** 支付成功、进入批改等待时触发：由 App 显示原有的全屏批改 Loading 界面 */
  onGradingStart?: () => void;
  /** 支付成功但最终失败/退款时触发：由 App 收起 Loading 并提示 */
  onFailed?: (message: string) => void;
}

type PayPhase = 'idle' | 'creating' | 'waiting-pay' | 'handoff' | 'refunded' | 'error';

const PaymentModal: React.FC<PaymentModalProps> = ({ isOpen, type, paperId, questionId, gradePayload, onClose, onPay, onPaid, onGradingStart, onFailed }) => {
  const [showExampleMobile, setShowExampleMobile] = useState(false);
  const [phase, setPhase] = useState<PayPhase>('idle');
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [orderNo, setOrderNo] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string>('');
  const pollRef = useRef<number | null>(null);
  // 是否已把「批改等待」交回给 App（避免重复触发 onGradingStart）
  const handoffRef = useRef(false);

  const desktop = isDesktopUA();
  const originalPrice = type === QuestionType.SMALL ? 0.49 : 0.99;
  // 限时促销价：小题 ¥0.19、大作文 ¥0.39（划线价为原价 0.49/0.99）
  const promoPrice = type === QuestionType.SMALL ? 0.19 : 0.39;

  // 关闭时清理轮询
  useEffect(() => {
    if (!isOpen) {
      if (pollRef.current) {
        clearTimeout(pollRef.current);
        pollRef.current = null;
      }
      handoffRef.current = false;
      setPhase('idle');
      setQrDataUrl('');
      setErrorMsg('');
      setOrderNo('');
    }
  }, [isOpen]);

  const stopPolling = () => {
    if (pollRef.current) {
      clearTimeout(pollRef.current);
      pollRef.current = null;
    }
  };

  const startPolling = (outTradeNo: string) => {
    const tick = async () => {
      try {
        const s = await getOrderStatus(outTradeNo);
        if (s.status === 'COMPLETED') {
          stopPolling();
          if (onPaid && s.grade_result) onPaid(s.grade_result);
          else onPay();
          return;
        }
        if (s.status === 'REFUNDED' || s.status === 'REFUND_FAILED') {
          stopPolling();
          if (handoffRef.current) {
            // 已在 App 的全屏 Loading 里，收起并提示
            onFailed?.('批改未能完成，已为你自动全额退款，款项将原路退回');
          } else {
            setPhase('refunded');
          }
          return;
        }
        if (s.status === 'PAY_FAILED' || s.status === 'CLOSED') {
          stopPolling();
          if (handoffRef.current) {
            onFailed?.('支付未完成或订单已关闭，请重新发起');
          } else {
            setPhase('error');
            setErrorMsg('支付未完成或订单已关闭，请重新发起');
          }
          return;
        }
        // 支付成功 → 立即隐藏弹窗，把等待界面交回 App 原有的全屏批改 Loading。
        // 弹窗保持挂载（isOpen 仍为 true）以便继续轮询，拿到报告后再回传。
        if (s.status === 'PAID' || s.status === 'GRADING') {
          if (!handoffRef.current) {
            handoffRef.current = true;
            setPhase('handoff');
            onGradingStart?.();
          }
        }
        pollRef.current = window.setTimeout(tick, 1500);
      } catch (e: any) {
        stopPolling();
        if (handoffRef.current) {
          onFailed?.(e?.message || '查询批改状态失败，请稍后在历史记录中查看');
        } else {
          setPhase('error');
          setErrorMsg(e?.message || '查询支付状态失败');
        }
      }
    };
    pollRef.current = window.setTimeout(tick, 1500);
  };

  const handleStartPay = async () => {
    // 手机端 UA 暂未开通支付（H5 权限申请中）：直接进入批改，不发起支付。
    // 正常情况下 App 在手机端不会打开本弹窗，这里是兜底。
    // 等 H5 权限下来后，删掉这个分支即可让手机端走支付流程。
    if (!desktop) {
      onPay();
      return;
    }
    setPhase('creating');
    setErrorMsg('');
    try {
      const r = await createOrder({
        questionType: type === QuestionType.SMALL ? 'SMALL' : 'ESSAY',
        paperId,
        questionKey: questionId,
        gradePayload,
      });
      setOrderNo(r.out_trade_no);
      const url = await QRCode.toDataURL(r.code_url, { width: 240, margin: 1, color: { dark: '#1d1d1f', light: '#ffffff' } });
      setQrDataUrl(url);
      setPhase('waiting-pay');
      startPolling(r.out_trade_no);
    } catch (e: any) {
      setPhase('error');
      setErrorMsg(e?.message || '创建订单失败，请稍后重试');
    }
  };

  if (!isOpen) return null;
  // 支付成功后不再占用屏幕：隐藏弹窗，由 App 显示原有的全屏「正在深度阅卷中」界面。
  // 组件保持挂载，轮询继续，拿到报告后通过 onPaid 回传。
  if (phase === 'handoff') return null;

  return (
    <div className="fixed inset-0 z-[110] flex items-center justify-center p-0 md:p-6 lg:p-8 animate-in fade-in duration-300">
      <div className="absolute inset-0 bg-black/60 md:backdrop-blur-md" onClick={() => { track.paymentModalClose(paperId); onClose(); }}></div>
      
      <div className={`bg-white md:rounded-[48px] shadow-2xl w-full h-full md:max-w-7xl md:max-h-[92vh] overflow-hidden relative z-10 flex flex-col md:flex-row animate-in zoom-in-95 slide-in-from-bottom-10 duration-500`}>
        
        {/* Close/Back Button */}
        <button 
          onClick={() => {
            if (showExampleMobile) {
              setShowExampleMobile(false);
            } else {
              track.paymentModalClose(paperId);
              onClose();
            }
          }} 
          className="absolute top-4 right-4 md:top-6 md:right-6 z-[50] w-10 h-10 rounded-full bg-[#f5f5f7] flex items-center justify-center text-[#86868b] hover:text-[#1d1d1f] hover:bg-[#e8e8ed] transition-all shadow-sm"
        >
          <i className={`fas ${showExampleMobile ? 'fa-arrow-left' : 'fa-times'} text-sm`}></i>
        </button>

        {/* Payment Section */}
        <div className={`w-full md:w-[380px] lg:w-[420px] shrink-0 bg-white p-6 md:p-10 flex flex-col border-b md:border-b-0 md:border-r border-black/[0.05] z-20 overflow-y-auto scrollbar-hide ${showExampleMobile ? 'hidden md:flex' : 'flex'}`}>
          <div className="flex-1 flex flex-col space-y-6 md:space-y-8">
            <div className="text-center md:text-left">
              <h3 className="text-2xl md:text-3xl font-bold text-[#1d1d1f] tracking-tight">解锁深度批改</h3>
              <p className="text-[#86868b] text-sm mt-2 font-medium">支付后立享全维度专业诊断报告</p>
            </div>
            
            <div className="text-center py-8 md:py-10 bg-[#f5f5f7] rounded-[40px] border border-black/[0.02] shadow-[inset_0_2px_10px_rgba(0,0,0,0.02)]">
              <p className="text-[10px] md:text-xs font-bold text-[#86868b] uppercase tracking-[0.2em] mb-4">
                {type === QuestionType.SMALL ? '小题智能批改' : '大作文深度精批'}
              </p>
              <div className="flex flex-col items-center justify-center gap-2">
                <div className="flex items-center justify-center text-[#86868b]">
                  <span className="text-lg md:text-xl font-bold mr-1 line-through">¥</span>
                  <span className="text-2xl md:text-3xl font-bold tracking-tighter line-through">{originalPrice.toFixed(2)}</span>
                </div>
                <div className="text-[#34c759] font-black text-2xl md:text-3xl tracking-tight">
                  {/* H5（手机端）保留原有「限时免费」文案；PC 端显示限时促销价 */}
                  {desktop ? `限时¥${promoPrice.toFixed(2)}` : '限时免费'}
                </div>
              </div>
            </div>

            {/* 二维码 / 支付状态区 */}
            {(phase === 'waiting-pay') && qrDataUrl && (
              <div className="flex flex-col items-center pt-1">
                <div className="bg-white p-4 rounded-[32px] shadow-[0_15px_40px_rgba(0,0,0,0.06)] border border-black/[0.03] mb-4">
                  <img src={qrDataUrl} className="w-44 h-44 rounded-xl" alt="微信支付二维码" />
                </div>
                <div className="flex items-center space-x-2 text-[#07c160] font-bold text-xs bg-[#07c160]/5 px-5 py-2 rounded-full border border-[#07c160]/10">
                  <i className="fab fa-weixin text-base"></i>
                  <span>请使用微信扫码支付</span>
                </div>
                {orderNo && (
                  <p className="mt-3 text-[10px] text-[#86868b] font-mono break-all text-center px-2">订单号 {orderNo}</p>
                )}
              </div>
            )}

            {phase === 'refunded' && (
              <div className="flex flex-col items-center pt-4 text-center">
                <i className="fas fa-rotate-left text-3xl text-[#ef9f27] mb-3"></i>
                <p className="text-sm font-bold text-[#1d1d1f]">批改未能完成，已为你自动退款</p>
                <p className="text-xs text-[#86868b] mt-2">款项将原路退回，请留意微信支付通知</p>
              </div>
            )}
          </div>

          <div className="mt-6 space-y-3">
            {!desktop ? (
              /* H5（手机端）：保留原有免费流程，点击直接批改，不创建订单、不收款 */
              <button
                onClick={() => { track.paymentModalConfirm(paperId); onPay(); }}
                className="w-full bg-[#07c160] text-white py-4 rounded-[20px] font-bold text-base shadow-xl shadow-green-500/20 active:scale-[0.98] transition-all flex items-center justify-center"
              >
                <span>立即批改</span>
              </button>
            ) : (
              <>
                {phase === 'idle' && (
                  <button
                    onClick={() => { track.paymentModalConfirm(paperId); handleStartPay(); }}
                    className="w-full bg-[#07c160] text-white py-4 rounded-[20px] font-bold text-base shadow-xl shadow-green-500/20 active:scale-[0.98] transition-all"
                  >
                    <span>确认支付并批改</span>
                  </button>
                )}

                {(phase === 'creating' || phase === 'waiting-pay') && (
                  <button disabled className="w-full bg-[#e8e8ed] text-[#86868b] py-3 rounded-[20px] font-bold text-sm cursor-not-allowed">
                    {phase === 'creating' ? '正在创建订单…' : '等待扫码支付…'}
                  </button>
                )}

                {(phase === 'error' || phase === 'refunded') && (
                  <button
                    onClick={() => { setPhase('idle'); setQrDataUrl(''); setErrorMsg(''); }}
                    className="w-full bg-[#0071e3] text-white py-3 rounded-[20px] font-bold text-sm hover:opacity-95 transition-all"
                  >
                    重新发起
                  </button>
                )}

                {phase === 'error' && errorMsg && (
                  <p className="text-center text-xs text-[#a32d2d] font-medium px-4">{errorMsg}</p>
                )}
              </>
            )}

            {/* Report Example Button */}
            <button
              onClick={() => setShowExampleMobile(true)}
              className="w-full bg-[#f5f5f7] text-[#1d1d1f] py-3 rounded-[20px] font-bold text-[13px] flex items-center justify-center space-x-2 border border-black/[0.05]"
            >
              <i className="fas fa-file-invoice-dollar text-[#0071e3]"></i>
              <span>查看批改报告示例</span>
            </button>

            <p className="text-center text-[10px] text-[#86868b] font-medium leading-relaxed opacity-60 px-4">
              支付成功后，阅卷系统将在15-30秒内完成深度诊断报告，支持随时回看
            </p>
          </div>
        </div>

        {/* Right: Detailed Example Side - Always Full in Desktop */}
        <div className={`flex-1 bg-[#fbfbfd] overflow-y-auto custom-scrollbar p-8 md:p-14 lg:p-16 ${showExampleMobile ? 'flex flex-col' : 'hidden md:flex flex-col'}`}>
          <div className="max-w-3xl mx-auto space-y-8 pb-20">
            <div>
              <div className="inline-flex items-center space-x-3 bg-blue-50 text-[#0071e3] px-3 py-1 rounded-full text-[10px] font-bold uppercase tracking-widest mb-6">
                <i className="fas fa-sparkles"></i>
                <span>批改报告深度预览</span>
              </div>
              <h4 className="text-2xl md:text-3xl lg:text-4xl font-black text-[#1d1d1f] tracking-tight mb-4 leading-tight">
                2023年公务员多省联考《申论》题（安徽A、普通选调卷）大作文批改示例
              </h4>
              <p className="text-[#86868b] text-sm md:text-base leading-relaxed font-medium border-l-4 border-[#0071e3] pl-5 md:pl-6 py-1.5">
                “给定资料4”：现代让传统更亲切鲜活，传统让现代更丰富厚重——自选角度、自拟题目写议论文（40分）。
              </p>
            </div>
            <div className="bg-white rounded-[32px] md:rounded-[48px] p-6 md:p-10 border border-black/[0.04] shadow-sm">
              <div className="prose prose-slate max-w-none prose-headings:text-[#1d1d1f] prose-p:text-[#1d1d1f] prose-li:text-[#1d1d1f] prose-strong:text-[#1d1d1f] prose-p:my-3 prose-ul:my-3 prose-ol:my-3 prose-li:my-1 prose-headings:mt-6 prose-headings:mb-3 first:prose-headings:mt-0 prose-headings:break-words prose-p:break-words prose-table:text-sm">
                <ReactMarkdown remarkPlugins={[remarkGfm]}>{REPORT_EXAMPLE_MARKDOWN}</ReactMarkdown>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default PaymentModal;

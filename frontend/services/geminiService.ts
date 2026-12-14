import { GradingResult, Question, Material } from "../types";
import { API_BASE } from "../constants";

export class GeminiService {
  constructor() {
    console.log("GeminiService initialized: 准备连接 Python 后端", API_BASE);
  }

  /** 构造批改请求体：下单存快照与直接批改共用同一份结构，避免不一致 */
  buildGradePayload(
    paperId: string,
    materials: Material[],
    question: Question,
    userAnswer: string,
    images?: string[]
  ): Record<string, unknown> {
    const hasImages = !!(images && images.length > 0);
    const answerText = (userAnswer && userAnswer.trim()) || (hasImages ? "（考生上传了作答图片，请根据图片内容批改）" : "");
    const gradingSessionId = `session-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const body: Record<string, unknown> = {
      paperId,
      gradingSessionId,
      materials,
      question: {
        id: question.id,
        type: question.type,
        title: question.title,
        requirements: question.requirements,
        maxScore: question.maxScore,
        materialIds: question.materialIds,
      },
      answers: { [question.id]: answerText },
      user_answer: answerText,
      question_id: question.id,
      has_images: hasImages,
    };
    if (hasImages) body.answer_images = images;
    return body;
  }

  async gradeEssay(
    paperId: string,
    materials: Material[],
    question: Question,
    userAnswer: string,
    images?: string[]
  ): Promise<GradingResult> {
    console.log("正在请求 Python 后端进行批改...", API_BASE);

    // 整卷材料一并提交，由后端按「试卷文件里该题目的 materialIds」精确筛选后发给模型。
    // 不在前端按 materialIds 预筛：APP 内置离线包/本地缓存可能版本较旧（例如题目只写了 ['m1']），
    // 前端预筛会把「资料1-4」截成 1 份材料，导致批改缺少材料依据。
    const materialsToSend = materials;

    try {
      const body = this.buildGradePayload(paperId, materialsToSend, question, userAnswer, images);
      const response = await fetch(`${API_BASE}/api/grade`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

      if (!response.ok) {
        let detail = `状态码: ${response.status}`;
        try {
          const errBody = await response.json();
          if (errBody.detail) detail += " — " + (typeof errBody.detail === "string" ? errBody.detail : JSON.stringify(errBody.detail));
        } catch {
          try {
            detail += " — " + (await response.text()).slice(0, 200);
          } catch {}
        }
        throw new Error(detail);
      }

      const result = await response.json();
      return result as GradingResult;
    } catch (error) {
      console.error("Gemini Grading Error (Frontend):", error);
      throw error;
    }
  }
}

export const geminiService = new GeminiService();
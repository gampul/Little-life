/**
 * AI 모델 호출 한곳 모음 (서버 전용)
 *
 * - 주 모델(AI_MODEL): 채팅·리포트처럼 여러 데이터를 엮어 판단하는 일
 * - 가벼운 모델(AI_MODEL_LIGHT): 검색 재순위·월별 요약·한 줄 문구처럼 짧고 잦은 일
 * 환경변수로 바꿀 수 있다. 새 모델이 요청을 거절하면(400·404) 예전 모델(gpt-4o-mini)로 한 번 더 시도한다
 * — gpt-4o-mini 는 2027-01-14 에 종료되므로 그 뒤에는 이 안전망이 동작하지 않는다.
 */
import OpenAI from 'openai';

export const AI_MODEL = process.env.AI_MODEL || 'gpt-6.2-sol';
export const AI_MODEL_LIGHT = process.env.AI_MODEL_LIGHT || 'gpt-6-luna';
const LEGACY_MODEL = 'gpt-4o-mini';

type Messages = OpenAI.Chat.Completions.ChatCompletionMessageParam[];
type Tools = OpenAI.Chat.Completions.ChatCompletionTool[];

export interface AiCallParams {
  messages: Messages;
  /** 답변 글에 쓸 토큰 상한 (추론 토큰은 따로 여유를 둔다) */
  maxTokens: number;
  /** 가벼운 모델 사용 */
  light?: boolean;
  tools?: Tools;
  toolChoice?: 'auto' | 'none';
  /** JSON 객체로만 답하게 */
  json?: boolean;
  /** 예전 모델로 넘어갔을 때만 쓰는 값 */
  temperature?: number;
}

export interface AiCallResult {
  message: OpenAI.Chat.Completions.ChatCompletionMessage | undefined;
  model: string;
}

const isLegacyName = (m: string) => /^gpt-(3|4)/.test(m);
/** 요청 형식·모델 이름 문제 (다른 방식으로 다시 시도해 볼 만한 오류) */
const isRequestError = (e: unknown) => {
  const status = (e as { status?: number })?.status;
  return status === 400 || status === 404 || status === 422;
};

function buildBody(model: string, p: AiCallParams, withReasoning: boolean): Record<string, unknown> {
  const body: Record<string, unknown> = { model, messages: p.messages };
  if (p.tools?.length) {
    body.tools = p.tools;
    body.tool_choice = p.toolChoice ?? 'auto';
  }
  if (p.json) body.response_format = { type: 'json_object' };

  if (isLegacyName(model)) {
    body.max_tokens = p.maxTokens;
    if (p.temperature != null) body.temperature = p.temperature;
    return body;
  }
  // 추론 모델: 추론에 쓰는 토큰도 상한에 포함되므로 여유를 둔다. temperature 는 보내지 않는다
  if (p.light) {
    // 가벼운 모델은 추론 없이 (도구 호출도 이 설정에서만 가능)
    body.max_completion_tokens = p.maxTokens + 200;
    if (withReasoning) body.reasoning_effort = 'none';
  } else {
    body.max_completion_tokens = p.maxTokens * 2 + 1500;
    if (withReasoning) body.reasoning_effort = 'low';
  }
  return body;
}

export async function aiComplete(
  openai: OpenAI,
  p: AiCallParams,
  options?: { timeout?: number }
): Promise<AiCallResult> {
  const model = p.light ? AI_MODEL_LIGHT : AI_MODEL;
  const call = async (m: string, withReasoning: boolean): Promise<AiCallResult> => {
    const completion = await openai.chat.completions.create(
      buildBody(m, p, withReasoning) as unknown as OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming,
      options
    );
    return { message: completion.choices[0]?.message, model: completion.model || m };
  };

  try {
    return await call(model, true);
  } catch (e) {
    if (!isRequestError(e) || isLegacyName(model)) throw e;
    console.warn(`AI model ${model} rejected the request:`, (e as Error)?.message);
    try {
      // 추론 강도 값을 받지 않는 모델일 수 있음
      return await call(model, false);
    } catch (e2) {
      if (!isRequestError(e2)) throw e2;
      console.warn(`AI model ${model} rejected again, falling back to ${LEGACY_MODEL}:`, (e2 as Error)?.message);
      return call(LEGACY_MODEL, false);
    }
  }
}

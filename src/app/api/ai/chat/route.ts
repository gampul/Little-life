import { NextRequest, NextResponse } from 'next/server';
import OpenAI from 'openai';
import { createSupabaseServer } from '../../../../lib/supabase_ssr';
import {
  addDays,
  collectInsightData,
  kstDate,
  stripHtml,
  weekdayOf,
  type InsightData,
} from '../../../../lib/aiInsights';
import { normalizeSubItems, normalizeSubValues, summarizeSubValues } from '../../../../lib/routineSubItems';
import { isEmbeddingSetupMissing, searchMemosSemantic } from '../../../../lib/memoEmbeddings';
import { aiComplete } from '../../../../lib/aiModel';
import {
  getFlowSummary,
  getMonthlyTrend,
  loadBalanceBook,
  netWorthTrend,
  searchTransactions,
  signedWonText,
  wonText,
} from '../../../../lib/aiFinance';
import { AI_CALENDAR_ENABLED, eventLine } from '../../../../lib/aiInsights';
import { listCalendarEvents } from '../../../../lib/googleCalendarServer';

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY || '' });

const MAX_HISTORY = 16; // 최근 대화 턴 수
const MAX_TOOL_ROUNDS = 5; // 도구 호출 라운드 상한
const MAX_MESSAGE_CHARS = 2000; // 한 번에 보낼 수 있는 질문 길이

type ChatTurn = { role: 'user' | 'assistant'; content: string };

async function getSupabaseWithUserId() {
  const supabase = await createSupabaseServer();
  const { data } = await supabase.auth.getUser();
  return { supabase, userId: data.user?.id ?? null };
}

const isoDate = /^\d{4}-\d{2}-\d{2}$/;
const clampRange = (from?: string, to?: string, defaultDays = 7) => {
  const today = kstDate();
  let t = to && isoDate.test(to) ? to : today;
  if (t > today) t = today;
  let f = from && isoDate.test(from) ? from : addDays(t, -(defaultDays - 1));
  if (f > t) f = t;
  // 상한 120일
  if (Date.parse(t) - Date.parse(f) > 120 * 86400000) f = addDays(t, -119);
  return { from: f, to: t };
};

// ============================================
// 도구 정의 — "무엇을 알고 싶은가" 단위
// ============================================
const allTools: OpenAI.Chat.Completions.ChatCompletionTool[] = [
  {
    type: 'function',
    function: {
      name: 'get_routine_stats',
      description:
        '기간 동안의 루틴 달성 통계. 루틴별 달성일/전체일·달성률·연속일, 숫자형 합계, 복합형(800km 등) 하위 항목 횟수·합계, 날짜별 완료 수, 오늘 완료/미완료 목록, 기간 내 한 줄 메모. "이번 주 루틴 어땠어", "독서 며칠 했어", "800km 얼마나 했어", "오늘 뭐 남았어" 류.',
      parameters: {
        type: 'object',
        properties: {
          from: { type: 'string', description: '시작일 YYYY-MM-DD (기본: 오늘-6일)' },
          to: { type: 'string', description: '종료일 YYYY-MM-DD (기본: 오늘)' },
          routine: { type: 'string', description: '특정 루틴 이름(부분 일치). 생략하면 전체' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_day_detail',
      description:
        '특정 하루의 상세: 그날 각 루틴의 체크 여부·값·메모, 체중, 그날 쓴 일기 전문. "어제 뭐 했어", "9월 17일 어땠어", "그날 일기 보여줘" 류. 날짜가 대화에서 정해졌으면 그 날짜를 넣는다.',
      parameters: {
        type: 'object',
        properties: { date: { type: 'string', description: 'YYYY-MM-DD' } },
        required: ['date'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_diary',
      description:
        '일기 목록 열람(정확 일치). 기간·카테고리로 최신순 글을 가져오거나, 정확한 단어(제목·본문 부분 일치)로 찾는다. "지난달 일기 요약", "독서 카테고리 최근 글", "9월에 쓴 글 목록", 고유명사·정확한 단어 검색에 적합. 기간 제한 없음(오래된 글도 가능). 의미·주제로 찾을 때는 semantic_search_diary 를 쓴다.',
      parameters: {
        type: 'object',
        properties: {
          keyword: { type: 'string', description: '정확히 포함될 단어 (선택)' },
          category: { type: 'string', description: '카테고리 이름 (선택, 목록 참고)' },
          from: { type: 'string', description: '시작일 YYYY-MM-DD (선택)' },
          to: { type: 'string', description: '종료일 YYYY-MM-DD (선택)' },
          limit: { type: 'number', description: '최대 개수 (기본 8, 최대 20)' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'semantic_search_diary',
      description:
        '일기 의미 검색(전체 기간). 질문의 뜻과 비슷한 내용을 쓴 글을 찾는다 — 표현이 달라도 됨("회사 옮길까" 로 쓴 글을 "이직 고민" 으로 찾음). "내가 ~에 대해 뭐라고 썼지", "~했을 때 기분", "비슷한 고민 한 적 있어?", "예전에 ~ 생각한 적", 주제·감정·상황 질문에 우선 사용. 기간·카테고리로 좁힐 수 있다.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '찾고 싶은 내용을 자연어 한 문장으로 (사용자 질문을 그대로 넣기보다 핵심 주제로)' },
          category: { type: 'string', description: '카테고리 이름 (선택)' },
          from: { type: 'string', description: '시작일 YYYY-MM-DD (선택)' },
          to: { type: 'string', description: '종료일 YYYY-MM-DD (선택)' },
          limit: { type: 'number', description: '최대 개수 (기본 6, 최대 12)' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_weight_trend',
      description: '기간 동안 체중 기록: 시작·최근·최저·최고·변화량·날짜별 추이, 그리고 사용자가 체중과 함께 남긴 메모. "체중 어때", "한 달 전보다", "살 빠졌어?", "체중 기록에 뭐라고 썼지" 류.',
      parameters: {
        type: 'object',
        properties: {
          from: { type: 'string', description: '시작일 YYYY-MM-DD (기본: 오늘-29일)' },
          to: { type: 'string', description: '종료일 YYYY-MM-DD (기본: 오늘)' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_finance_summary',
      description:
        '기간의 가계부 요약: 수입·지출 합계와 건수, 수입−지출, 분류별·세부 분류별 지출/수입(금액·비율·건수), 금액이 큰 지출, 그리고 바로 앞 같은 길이 기간과의 비교. "이번 달 얼마 썼어", "지난주 지출 어땠어", "식비 비중", "어디에 제일 많이 썼어", "지난달보다 늘었어?" 류. 자산이체는 수입·지출에 넣지 않는다.',
      parameters: {
        type: 'object',
        properties: {
          from: { type: 'string', description: '시작일 YYYY-MM-DD (기본: 이번 달 1일)' },
          to: { type: 'string', description: '종료일 YYYY-MM-DD (기본: 오늘)' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_finance_trend',
      description:
        '월별 수입 또는 지출 추이(최근 N개월, 이번 달은 오늘까지). 분류·세부 분류로 좁힐 수 있다. "배당금 월별로", "올해 식비 추이", "카페에 매달 얼마 써", "근로소득 변화" 류. 분류 이름은 부분 일치.',
      parameters: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: ['수입', '지출'], description: '수입 또는 지출' },
          category: { type: 'string', description: '분류 이름 (선택, 목록 참고)' },
          sub_category: { type: 'string', description: '세부 분류 이름 (선택)' },
          months: { type: 'number', description: '최근 몇 개월 (기본 12, 최대 60)' },
        },
        required: ['type'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_transactions',
      description:
        '개별 거래 찾기. 메모·분류·세부 분류에 들어간 단어, 분류, 계좌(결제수단), 기간, 최소 금액으로 찾고 합계·건수와 목록을 돌려준다. "스타벅스에 얼마 썼어", "10만원 넘게 쓴 것", "KODEX 배당 내역", "우리카드로 결제한 것", "어제 뭐 샀어" 류. 기간을 안 주면 전체 기간.',
      parameters: {
        type: 'object',
        properties: {
          keyword: { type: 'string', description: '메모·분류·세부 분류에 포함된 단어 (선택)' },
          category: { type: 'string', description: '분류 이름 (선택)' },
          asset: { type: 'string', description: '계좌·카드 이름 (선택, 부분 일치)' },
          type: { type: 'string', enum: ['수입', '지출', '자산이체'], description: '유형 (선택. 생략하면 수입·지출)' },
          from: { type: 'string', description: '시작일 YYYY-MM-DD (선택)' },
          to: { type: 'string', description: '종료일 YYYY-MM-DD (선택)' },
          min_amount: { type: 'number', description: '이 금액 이상만 (선택)' },
          sort: { type: 'string', enum: ['recent', 'amount'], description: '최신순(기본) 또는 금액 큰 순' },
          limit: { type: 'number', description: '목록 최대 개수 (기본 15, 최대 40)' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_assets',
      description:
        '자산·부채·순자산. 기준일의 합계, 그룹별(현금·예금, 투자, 부동산, 카드, 대출 등) 금액과 비율, 그룹 안 계좌별 잔액, 그리고 한 달 전·1년 전과의 비교. "내 순자산 얼마야", "자산 구성", "부채 얼마 남았어", "카드값 얼마 쌓였어", "작년보다 얼마 늘었어" 류.',
      parameters: {
        type: 'object',
        properties: {
          date: { type: 'string', description: '기준일 YYYY-MM-DD (기본: 오늘)' },
          compare_date: { type: 'string', description: '따로 비교하고 싶은 날짜 YYYY-MM-DD (선택)' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_networth_trend',
      description: '월말 기준 자산·부채·순자산 추이(최근 N개월, 이번 달은 오늘까지). "순자산 추이", "자산이 언제부터 늘었어", "부채 줄고 있어?" 류.',
      parameters: {
        type: 'object',
        properties: { months: { type: 'number', description: '최근 몇 개월 (기본 12, 최대 60)' } },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_calendar_events',
      description:
        '구글 캘린더 일정(지난 일정·앞으로의 일정 모두). "이번 주 일정", "내일 뭐 있어", "지난주에 약속 많았나", 일정과 루틴·지출을 함께 볼 때. 한 번에 최대 62일.',
      parameters: {
        type: 'object',
        properties: {
          from: { type: 'string', description: '시작일 YYYY-MM-DD (기본: 오늘)' },
          to: { type: 'string', description: '종료일 YYYY-MM-DD (기본: 시작일+6일)' },
        },
      },
    },
  },
];
// 구글 캘린더 일정은 개인정보처리방침에 맞춰 꺼 둠 (AI_CALENDAR_ENABLED 참고)
const tools = allTools.filter((t) => AI_CALENDAR_ENABLED || (t.type === 'function' && t.function.name !== 'get_calendar_events'));

// ============================================
// 도구 구현
// ============================================
const routineSummary = (d: InsightData, filter?: string) => {
  const list = filter
    ? d.routines.filter((r) => r.label.toLowerCase().includes(filter.toLowerCase()))
    : d.routines;
  return list.map((r) => ({
    routine: r.label,
    type: r.type,
    done: `${r.doneDays}/${r.totalDays}일`,
    rate: `${r.rate}%`,
    streak: `${r.streak}일 연속`,
    ...(r.type === 'number' ? { sum: `${r.sum}${r.unit || ''}`, avg: `${r.avg}${r.unit || ''}/일` } : {}),
    ...(r.subItems ? { items: r.subItems.map((s) => `${s.label}: ${s.count}회${s.sum ? ` 합계 ${s.sum}${s.unit}` : ''}`) } : {}),
    missedDates: r.missedDates.slice(0, 7),
    memos: r.memos.slice(-5),
  }));
};

async function getRoutineStats(args: { from?: string; to?: string; routine?: string }) {
  const { supabase, userId } = await getSupabaseWithUserId();
  if (!userId) return { error: '로그인이 필요합니다.' };
  const { from, to } = clampRange(args.from, args.to, 7);
  const d = await collectInsightData(supabase, userId, 'weekly', { range: { from, to }, diaryCharLimit: 0 });
  const routines = routineSummary(d, args.routine);
  if (args.routine && routines.length === 0) {
    return { period: `${from} ~ ${to}`, message: `'${args.routine}' 와 비슷한 이름의 루틴이 없습니다.`, availableRoutines: d.routines.map((r) => r.label) };
  }
  return {
    period: `${from} ~ ${to} (${d.days}일)`,
    today: `${d.today} (${weekdayOf(d.today)})`,
    routines,
    dailyCompletion: d.dailyCompletion.map((c) => `${c.date}(${weekdayOf(c.date)}) ${c.done}/${c.total}`),
    todayDone: d.todayDone,
    todayMissed: d.todayMissed,
  };
}

async function getDayDetail(args: { date: string }) {
  const { supabase, userId } = await getSupabaseWithUserId();
  if (!userId) return { error: '로그인이 필요합니다.' };
  const today = kstDate();
  const date = isoDate.test(args.date || '') ? args.date : today;
  if (date > today) return { error: `${date} 는 미래 날짜입니다. 오늘은 ${today} 입니다.` };

  const [{ data: templates }, checksRes, { data: rec }, { data: memos }] = await Promise.all([
    supabase
      .from('routine_templates')
      .select('id, label, type, unit, sort_order, sub_items')
      .eq('user_id', userId)
      .is('deleted_at', null)
      .order('sort_order', { ascending: true }),
    supabase
      .from('daily_routine_checks')
      .select('routine_id, checked, value, memo, sub_values, image_urls')
      .eq('user_id', userId)
      .eq('date', date),
    supabase.from('daily_records').select('weight, daily_memo').eq('user_id', userId).eq('date', date).maybeSingle(),
    supabase
      .from('memos')
      .select('title, content, created_at, memo_categories(name)')
      .gte('created_at', `${date}T00:00:00+09:00`)
      .lte('created_at', `${date}T23:59:59+09:00`)
      .order('created_at', { ascending: true })
      .limit(10),
  ]);

  const checks = new Map<string, any>();
  for (const c of checksRes.data || []) checks.set(c.routine_id, c);
  const routines = (templates || []).map((t: any) => {
    const c = checks.get(t.id);
    const done = !!c?.checked;
    let value: string | null = null;
    if (done && t.type === 'number' && c.value != null) value = `${c.value}${t.unit || ''}`;
    if (done && t.type === 'multi') value = summarizeSubValues(normalizeSubValues(c.sub_values), normalizeSubItems(t.sub_items)) || '체크만';
    return {
      routine: t.label,
      done,
      ...(value ? { value } : {}),
      ...(c?.memo ? { memo: String(c.memo) } : {}),
      ...(Array.isArray(c?.image_urls) && c.image_urls.length ? { photos: c.image_urls.length } : {}),
    };
  });

  return {
    date: `${date} (${weekdayOf(date)})`,
    completed: `${routines.filter((r) => r.done).length}/${routines.length}`,
    routines,
    weight: rec?.weight != null ? `${rec.weight}kg` : null,
    dailyMemo: rec?.daily_memo || null,
    diary: (memos || []).map((m: any) => ({
      title: m.title || '제목 없음',
      category: m.memo_categories?.name ?? null,
      text: stripHtml(m.content || '').slice(0, 2000),
    })),
  };
}

async function searchDiary(args: { keyword?: string; category?: string; from?: string; to?: string; limit?: number }) {
  const { supabase, userId } = await getSupabaseWithUserId();
  if (!userId) return { error: '로그인이 필요합니다.' };
  const limit = Math.min(Math.max(Number(args.limit) || 8, 1), 20);
  const keyword = (args.keyword || '').trim();
  const category = (args.category || '').trim();

  // memos 에는 user_id 컬럼이 없음 (RLS 스코프)
  let q = supabase
    .from('memos')
    .select(category ? 'title, content, created_at, memo_categories!inner(name)' : 'title, content, created_at, memo_categories(name)')
    .order('created_at', { ascending: false })
    .limit(limit);
  if (args.from && isoDate.test(args.from)) q = q.gte('created_at', `${args.from}T00:00:00+09:00`);
  if (args.to && isoDate.test(args.to)) q = q.lte('created_at', `${args.to}T23:59:59+09:00`);
  if (keyword) q = q.or(`title.ilike.%${keyword}%,content.ilike.%${keyword}%`);
  if (category) q = q.ilike('memo_categories.name', `%${category}%`);

  const { data, error } = await q;
  if (error) return { error: error.message };
  if (!data || data.length === 0) {
    return {
      count: 0,
      message: keyword
        ? `'${keyword}' 가 들어간 일기가 없습니다. 표현이 다를 수 있으니 semantic_search_diary 로 다시 찾아보세요.`
        : category
          ? `'${category}' 카테고리에 해당 기간 일기가 없습니다.`
          : '해당 기간에 일기가 없습니다.',
    };
  }
  const perEntry = data.length > 6 ? 900 : 1800;
  return {
    count: data.length,
    keyword: keyword || null,
    entries: data.map((m: any) => {
      const text = stripHtml(m.content || '');
      const d = kstDate(new Date(m.created_at));
      return {
        date: `${d} (${weekdayOf(d)})`,
        title: m.title || '제목 없음',
        category: m.memo_categories?.name ?? null,
        text: text.length > perEntry ? `${text.slice(0, perEntry)}…(이하 생략, 총 ${text.length}자)` : text,
      };
    }),
  };
}

async function getWeightTrend(args: { from?: string; to?: string }) {
  const { supabase, userId } = await getSupabaseWithUserId();
  if (!userId) return { error: '로그인이 필요합니다.' };
  const { from, to } = clampRange(args.from, args.to, 30);
  const baseQ = (cols: string) =>
    supabase.from('daily_records').select(cols).eq('user_id', userId).gte('date', from).lte('date', to).not('weight', 'is', null).order('date', { ascending: true });
  let res: { data: any[] | null; error: { code?: string; message?: string } | null } = await baseQ('date, weight, weight_memo');
  if (res.error && (res.error.code === '42703' || /weight_memo/.test(res.error.message || ''))) res = await baseQ('date, weight');
  const series = ((res.data as any[]) || [])
    .map((r: any) => ({ date: r.date as string, kg: Number(r.weight), memo: typeof r.weight_memo === 'string' && r.weight_memo.trim() ? r.weight_memo.trim().slice(0, 200) : null }))
    .filter((r) => r.kg > 0);
  if (series.length === 0) return { period: `${from} ~ ${to}`, message: '해당 기간에 체중 기록이 없습니다.' };
  const kgs = series.map((s) => s.kg);
  const first = series[0];
  const last = series[series.length - 1];
  return {
    period: `${from} ~ ${to}`,
    count: series.length,
    first: `${first.date} ${first.kg}kg`,
    last: `${last.date} ${last.kg}kg`,
    delta: `${(last.kg - first.kg >= 0 ? '+' : '')}${Math.round((last.kg - first.kg) * 10) / 10}kg`,
    min: `${Math.min(...kgs)}kg`,
    max: `${Math.max(...kgs)}kg`,
    avg: `${Math.round((kgs.reduce((a, b) => a + b, 0) / kgs.length) * 10) / 10}kg`,
    series: series.map((s) => `${s.date.slice(5)} ${s.kg}`).join(', '),
    memos: series.filter((s) => s.memo).slice(-10).map((s) => `${s.date}: ${s.memo}`),
  };
}

// ============================================
// 의미 검색 재순위(rerank) — 벡터 유사도 후보를 LLM 이 질문 기준으로 한 번 더 채점해 관련 없는 글을 걸러낸다
// ============================================
const RERANK_CANDIDATES = 12; // 재순위에 넘길 후보 수 (벡터 검색은 넉넉히 가져온다)
const RERANK_KEEP_SCORE = 2; // 0~3점 중 이 점수 이상만 답변 근거로 사용
const RERANK_SNIPPET = 700; // 후보당 채점에 보여줄 글자 수
const RERANK_TIMEOUT_MS = 8000;

type RerankResult<T> = { kept: (T & { relevance: number })[]; weak: (T & { relevance: number })[]; applied: boolean };

async function rerankMatches<T extends { date: string; title: string; text: string; similarity: number }>(
  question: string,
  query: string,
  candidates: T[]
): Promise<RerankResult<T>> {
  const passthrough = (): RerankResult<T> => ({ kept: candidates.map((c) => ({ ...c, relevance: -1 })), weak: [], applied: false });
  if (candidates.length === 0) return { kept: [], weak: [], applied: false };

  const list = candidates
    .map((c, i) => `[${i}] ${c.date} — ${c.title}\n${c.text.replace(/\s+/g, ' ').slice(0, RERANK_SNIPPET)}`)
    .join('\n\n');
  try {
    const { message: rerankMessage } = await aiComplete(
      openai,
      {
        light: true,
        temperature: 0,
        maxTokens: 400,
        json: true,
        messages: [
          {
            role: 'system',
            content: `너는 개인 일기 검색 결과의 관련성 심사자다. 사용자 질문에 답하는 데 각 발췌가 얼마나 쓸모 있는지 0~3점으로 매긴다.
3 = 질문의 주제·대상을 직접 다룸 (답의 핵심 근거)
2 = 관련 내용이 분명히 있음 (보조 근거)
1 = 단어나 분위기만 비슷함
0 = 무관
표현이 달라도 뜻이 같으면 관련 있다고 본다(예: "회사 옮길까" ↔ 이직 고민). 발췌에 없는 내용을 추측하지 않는다.
JSON 으로만 답한다: {"scores":[{"i":0,"s":3},...]} — 모든 후보를 빠짐없이.`,
          },
          { role: 'user', content: `사용자 질문: ${question || query}\n검색 의도: ${query}\n\n후보:\n${list}` },
        ],
      },
      { timeout: RERANK_TIMEOUT_MS }
    );
    const raw = rerankMessage?.content || '';
    const parsed = JSON.parse(raw) as { scores?: { i: number; s: number }[] };
    const score = new Map<number, number>();
    for (const x of parsed.scores || []) {
      const i = Number(x.i);
      const v = Number(x.s);
      if (Number.isInteger(i) && i >= 0 && i < candidates.length && Number.isFinite(v)) score.set(i, Math.max(0, Math.min(3, v)));
    }
    if (score.size === 0) return passthrough();
    const scored = candidates
      .map((c, i) => ({ ...c, relevance: score.get(i) ?? 0 }))
      .sort((a, b) => b.relevance - a.relevance || b.similarity - a.similarity);
    return {
      kept: scored.filter((c) => c.relevance >= RERANK_KEEP_SCORE),
      weak: scored.filter((c) => c.relevance === 1).slice(0, 2),
      applied: true,
    };
  } catch (e) {
    // 재순위 실패(타임아웃·파싱 오류)는 검색 자체를 막지 않는다 — 벡터 순위 그대로 사용
    console.warn('rerank failed:', (e as Error)?.message);
    return passthrough();
  }
}

async function semanticSearchDiary(
  args: { query?: string; category?: string; from?: string; to?: string; limit?: number },
  ctx: ToolCtx
) {
  const { supabase, userId } = await getSupabaseWithUserId();
  if (!userId) return { error: '로그인이 필요합니다.' };
  const query = (args.query || '').trim();
  if (!query) return { error: 'query 가 필요합니다.' };
  const limit = Math.min(Math.max(Number(args.limit) || 6, 1), 12);
  try {
    const candidates = await searchMemosSemantic(supabase, query, {
      limit: Math.max(limit, RERANK_CANDIDATES),
      category: (args.category || '').trim() || null,
      from: args.from && isoDate.test(args.from) ? args.from : null,
      to: args.to && isoDate.test(args.to) ? args.to : null,
    });
    if (candidates.length === 0) {
      return { count: 0, message: '비슷한 내용의 일기를 찾지 못했습니다. (AI Agent 페이지에서 "일기 색인" 이 완료되어 있어야 검색됩니다.)' };
    }

    const { kept, weak, applied } = await rerankMatches(ctx.question, query, candidates);
    ctx.trace?.push({
      tool: 'semantic_search_diary',
      query,
      rerankApplied: applied,
      vectorTop: candidates.map((c) => `${c.date.slice(0, 10)} ${c.title} (${c.similarity})`),
      kept: kept.map((c) => `${c.date.slice(0, 10)} ${c.title} [${c.relevance}]`),
    });
    const entries = kept.slice(0, limit);
    if (entries.length === 0) {
      return {
        count: 0,
        query,
        message:
          '질문과 직접 관련된 일기를 찾지 못했습니다. 관련 글이 없다고 답하거나, 정확한 단어가 있다면 search_diary 로 다시 찾아본다.',
        ...(weak.length
          ? { weakCandidates: weak.map((m) => ({ date: m.date, title: m.title, text: m.text.slice(0, 200) })), weakNote: '단어·분위기만 비슷한 글 — 근거로 인용하지 않는다' }
          : {}),
      };
    }
    return {
      count: entries.length,
      query,
      filtered: applied ? `후보 ${candidates.length}개 중 관련 ${kept.length}개` : undefined,
      note: 'text 는 글에서 가장 관련 있는 부분(발췌)이다. relevance 3 = 핵심 근거, 2 = 보조 근거. 전문이 필요하면 get_day_detail(date) 로 그날 일기를 읽는다.',
      entries: entries.map((m) => ({
        date: m.date,
        title: m.title,
        category: m.category,
        ...(applied ? { relevance: m.relevance } : { similarity: m.similarity }),
        text: m.text,
      })),
    };
  } catch (e: any) {
    if (isEmbeddingSetupMissing(e)) {
      return { error: '의미 검색 준비가 안 되어 있습니다(임베딩 테이블 없음). 대신 search_diary 를 사용하세요.' };
    }
    return { error: e?.message || '의미 검색 오류' };
  }
}

// ---- 가계부·자산·일정 ----
const validDate = (v: unknown): v is string => typeof v === 'string' && isoDate.test(v) && !Number.isNaN(Date.parse(v));
/** 가계부 기간: 미래는 오늘로, 최대 3년 */
const financeRange = (from?: string, to?: string) => {
  const today = kstDate();
  let t = validDate(to) ? to : today;
  if (t > today) t = today;
  let f = validDate(from) ? from : `${t.slice(0, 7)}-01`;
  if (f > t) f = t;
  if (Date.parse(t) - Date.parse(f) > 1096 * 86400000) f = addDays(t, -1095);
  return { from: f, to: t };
};
const pctChange = (cur: number, prev: number) => (prev > 0 ? `${cur >= prev ? '+' : ''}${Math.round(((cur - prev) / prev) * 100)}%` : '비교 불가(직전 0원)');

async function getFinanceSummary(args: { from?: string; to?: string }) {
  const { supabase, userId } = await getSupabaseWithUserId();
  if (!userId) return { error: '로그인이 필요합니다.' };
  const { from, to } = financeRange(args.from, args.to);
  const f = await getFlowSummary(supabase, userId, from, to);
  if (f.incomeCount + f.expenseCount === 0) {
    return { period: `${from} ~ ${to}`, message: '이 기간에는 수입·지출 기록이 없습니다.', previousPeriod: `${f.prevFrom} ~ ${f.prevTo}`, previousExpense: wonText(f.prevExpense) };
  }
  const cat = (c: (typeof f.expenseByCategory)[number]) => ({
    category: c.category,
    total: wonText(c.total),
    share: `${c.share}%`,
    count: c.count,
    previous: wonText(c.prevTotal),
    change: signedWonText(c.total - c.prevTotal),
    ...(c.subs.length > 1 || (c.subs[0] && c.subs[0].name !== '기타')
      ? { subs: c.subs.slice(0, 8).map((s) => `${s.name} ${wonText(s.total)} (${s.count}건)`) }
      : {}),
  });
  return {
    period: `${from} ~ ${to} (${f.days}일)`,
    previousPeriod: `${f.prevFrom} ~ ${f.prevTo} (바로 앞 ${f.days}일)`,
    income: { total: wonText(f.income), count: f.incomeCount, previous: wonText(f.prevIncome), change: pctChange(f.income, f.prevIncome) },
    expense: { total: wonText(f.expense), count: f.expenseCount, previous: wonText(f.prevExpense), change: pctChange(f.expense, f.prevExpense), perDay: wonText(f.expense / f.days) },
    net: signedWonText(f.net),
    expenseByCategory: f.expenseByCategory.slice(0, 15).map(cat),
    incomeByCategory: f.incomeByCategory.slice(0, 10).map(cat),
    largestExpenses: f.topExpenses.map((t) => `${t.date} ${wonText(t.amount)} ${t.category}${t.memo ? ` — ${t.memo}` : ''}`),
  };
}

async function getFinanceTrend(args: { type?: string; category?: string; sub_category?: string; months?: number }) {
  const { supabase, userId } = await getSupabaseWithUserId();
  if (!userId) return { error: '로그인이 필요합니다.' };
  const type = args.type === '수입' ? '수입' : '지출';
  const t = await getMonthlyTrend(supabase, userId, {
    type,
    category: args.category?.trim() || null,
    subCategory: args.sub_category?.trim() || null,
    months: Number(args.months) || 12,
  });
  return {
    type,
    category: t.category ?? '전체',
    subCategory: t.subCategory ?? undefined,
    months: t.months.map((m) => `${m.month}: ${wonText(m.total)} (${m.count}건)`),
    total: wonText(t.total),
    averageOfMonthsWithRecords: wonText(t.average),
    note: `마지막 달(${t.months[t.months.length - 1]?.month})은 오늘까지의 합계입니다.${t.total === 0 ? ' 조건에 맞는 거래가 없습니다 — 분류 이름을 확인하세요.' : ''}`,
  };
}

async function searchTx(args: {
  keyword?: string; category?: string; asset?: string; type?: string; from?: string; to?: string; min_amount?: number; sort?: string; limit?: number;
}) {
  const { supabase, userId } = await getSupabaseWithUserId();
  if (!userId) return { error: '로그인이 필요합니다.' };
  const today = kstDate();
  const to = validDate(args.to) ? (args.to > today ? today : args.to) : null;
  const from = validDate(args.from) ? args.from : null;
  const limit = Math.max(1, Math.min(40, Math.round(Number(args.limit) || 15)));
  const type = args.type === '수입' || args.type === '지출' || args.type === '자산이체' ? args.type : undefined;
  const r = await searchTransactions(supabase, userId, {
    from,
    to,
    keyword: args.keyword?.trim() || undefined,
    category: args.category?.trim() || undefined,
    asset: args.asset?.trim() || undefined,
    type,
    minAmount: Number(args.min_amount) || undefined,
    sort: args.sort === 'amount' ? 'amount' : 'recent',
    limit,
  });
  if (r.matched === 0) return { period: `${from ?? '처음'} ~ ${to ?? today}`, message: '조건에 맞는 거래가 없습니다.' };
  return {
    period: `${from ?? '처음'} ~ ${to ?? today}`,
    matched: `${r.matched}건, 합계 ${wonText(r.total)}${type ? '' : ' (수입·지출이 섞여 있을 수 있음 — type 을 확인)'}`,
    showing: r.shown.length,
    transactions: r.shown.map((t) => ({
      date: t.date,
      type: t.type,
      amount: wonText(t.amount),
      category: t.sub_category ? `${t.category} > ${t.sub_category}` : t.category,
      account: t.transfer_asset ? `${t.asset} → ${t.transfer_asset}` : t.asset,
      memo: t.memo,
    })),
  };
}

async function getAssets(args: { date?: string; compare_date?: string }) {
  const { supabase, userId } = await getSupabaseWithUserId();
  if (!userId) return { error: '로그인이 필요합니다.' };
  const today = kstDate();
  const date = validDate(args.date) && args.date <= today ? args.date : today;
  const book = await loadBalanceBook(supabase, userId);
  if (!book.firstDate) return { message: '거래 기록이 없어 자산을 계산할 수 없습니다.' };
  const snap = book.snapshot(date);
  const cmp = (label: string, d: string) => {
    if (d < book.firstDate!) return null;
    const p = book.at(d);
    return { when: `${label} (${d})`, netWorth: wonText(p.netWorth), assets: wonText(p.assets), debts: wonText(p.debts), netWorthChangeSince: signedWonText(snap.netWorth - p.netWorth) };
  };
  const [y, m, d] = date.split('-').map(Number);
  const monthAgo = addDays(date, -30);
  const yearAgo = `${y - 1}-${String(m).padStart(2, '0')}-${String(Math.min(d, 28)).padStart(2, '0')}`;
  const group = (g: (typeof snap.assetGroups)[number]) => ({
    group: g.name,
    total: wonText(g.total),
    share: `${g.share}%`,
    accounts: g.accounts.slice(0, 12).map((a) => `${a.name} ${wonText(a.amount)}`),
    ...(g.accounts.length > 12 ? { moreAccounts: g.accounts.length - 12 } : {}),
  });
  return {
    asOf: date,
    assets: wonText(snap.assets),
    debts: wonText(snap.debts),
    netWorth: wonText(snap.netWorth),
    assetGroups: snap.assetGroups.map(group),
    debtGroups: snap.debtGroups.map(group),
    comparisons: [
      cmp('30일 전', monthAgo),
      cmp('1년 전', yearAgo),
      validDate(args.compare_date) && args.compare_date < date ? cmp('요청한 날짜', args.compare_date) : null,
    ].filter(Boolean),
    note: '가계부 거래를 모두 더해 계산한 계좌 잔액입니다. 잔액이 0보다 크면 자산, 작으면 부채(카드로 쓰고 아직 갚지 않은 돈 포함)로 셉니다. 투자 자산은 기록한 금액 기준이며 시세를 자동으로 반영하지 않습니다.',
  };
}

async function getNetworthTrend(args: { months?: number }) {
  const { supabase, userId } = await getSupabaseWithUserId();
  if (!userId) return { error: '로그인이 필요합니다.' };
  const book = await loadBalanceBook(supabase, userId);
  if (!book.firstDate) return { message: '거래 기록이 없어 자산을 계산할 수 없습니다.' };
  const points = netWorthTrend(book, Number(args.months) || 12);
  const first = points[0];
  const last = points[points.length - 1];
  return {
    monthEnds: points.map((p) => `${p.date}: 순자산 ${wonText(p.netWorth)} (자산 ${wonText(p.assets)}, 부채 ${wonText(p.debts)})`),
    change: first && last ? `${first.date} → ${last.date} 순자산 ${signedWonText(last.netWorth - first.netWorth)}` : undefined,
    note: '각 달의 마지막 날 기준이며, 마지막 줄은 오늘까지입니다.',
  };
}

async function getCalendarEvents(args: { from?: string; to?: string }) {
  const { supabase, userId } = await getSupabaseWithUserId();
  if (!userId) return { error: '로그인이 필요합니다.' };
  const today = kstDate();
  const from = validDate(args.from) ? args.from : today;
  let to = validDate(args.to) && args.to >= from ? args.to : addDays(from, 6);
  if (Date.parse(to) - Date.parse(from) > 61 * 86400000) to = addDays(from, 61);
  const res = await listCalendarEvents(supabase, userId, from, to);
  if (res.status === 'not_configured' || res.status === 'not_connected') {
    return { error: '구글 캘린더가 연결되어 있지 않습니다. 설정에서 구글 캘린더를 연결하면 일정을 볼 수 있습니다.' };
  }
  if (res.status === 'list_failed') return { error: '구글 캘린더에서 일정을 불러오지 못했습니다. 잠시 뒤 다시 시도해 주세요.' };
  return {
    period: `${from} ~ ${to}`,
    today: `${today} (${weekdayOf(today)})`,
    count: res.events.length,
    events: res.events.slice(0, 120).map((e) => `${eventLine(e)}${e.calendarName ? ` [${e.calendarName}]` : ''}`),
    ...(res.events.length > 120 ? { note: `일정이 많아 앞의 120건만 보여 줍니다 (전체 ${res.events.length}건). 기간을 좁혀 다시 조회하세요.` } : {}),
    ...(res.partial ? { warning: '일부 캘린더는 불러오지 못했습니다.' } : {}),
  };
}

type ToolCtx = { question: string; trace?: Record<string, unknown>[] };

async function executeTool(name: string, args: any, ctx: ToolCtx) {
  switch (name) {
    case 'semantic_search_diary':
      return semanticSearchDiary(args || {}, ctx);
    case 'get_routine_stats':
      return getRoutineStats(args || {});
    case 'get_day_detail':
      return getDayDetail(args || {});
    case 'search_diary':
      return searchDiary(args || {});
    case 'get_weight_trend':
      return getWeightTrend(args || {});
    case 'get_finance_summary':
      return getFinanceSummary(args || {});
    case 'get_finance_trend':
      return getFinanceTrend(args || {});
    case 'search_transactions':
      return searchTx(args || {});
    case 'get_assets':
      return getAssets(args || {});
    case 'get_networth_trend':
      return getNetworthTrend(args || {});
    case 'get_calendar_events':
      return AI_CALENDAR_ENABLED ? getCalendarEvents(args || {}) : { error: '일정 조회는 꺼져 있습니다.' };
    default:
      return { error: `알 수 없는 도구: ${name}` };
  }
}

// ============================================
// 시스템 프롬프트 — 오늘 날짜 + 사용자의 루틴 목록을 넣어 지시어·루틴명 해석의 기준을 준다
// ============================================
async function buildSystemPrompt(): Promise<string> {
  const { supabase, userId } = await getSupabaseWithUserId();
  const today = kstDate();
  const wd = weekdayOf(today);
  // 이번 주 = 월요일 시작
  const dow = ['일', '월', '화', '수', '목', '금', '토'].indexOf(wd);
  const monday = addDays(today, -((dow + 6) % 7));

  let routineLines = '- (루틴 정보를 불러오지 못함)';
  let categoryLine = '(없음)';
  let expenseCats = '(기록 없음)';
  let incomeCats = '(기록 없음)';
  if (userId) {
    // 최근 거래 1,000건에서 쓰인 분류 (많이 쓴 순) — 분류 이름 해석의 기준
    const { data: recentTx } = await supabase
      .from('transactions')
      .select('transaction_type, category')
      .eq('user_id', userId)
      .in('transaction_type', ['수입', '지출'])
      .order('date', { ascending: false })
      .limit(1000);
    const count = (type: string) => {
      const m = new Map<string, number>();
      for (const r of (recentTx ?? []) as { transaction_type: string; category: string | null }[]) {
        if (r.transaction_type !== type) continue;
        const k = (r.category || '').trim() || '미분류';
        m.set(k, (m.get(k) ?? 0) + 1);
      }
      return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([k]) => k).join(', ');
    };
    expenseCats = count('지출') || expenseCats;
    incomeCats = count('수입') || incomeCats;
    const { data: cats } = await supabase.from('memo_categories').select('name').order('sort_order', { ascending: true }).limit(50);
    if (cats?.length) categoryLine = cats.map((c: any) => c.name).filter(Boolean).join(', ');
    const { data } = await supabase
      .from('routine_templates')
      .select('label, type, unit, sub_items')
      .eq('user_id', userId)
      .is('deleted_at', null)
      .order('sort_order', { ascending: true });
    if (data?.length) {
      routineLines = data
        .map((t: any) => {
          if (t.type === 'number') return `- ${t.label} (숫자형, 단위 ${t.unit || '없음'})`;
          if (t.type === 'multi')
            return `- ${t.label} (복합형: ${normalizeSubItems(t.sub_items).map((s) => `${s.label}[${s.unit || '체크'}]`).join(', ')})`;
          return `- ${t.label} (체크형)`;
        })
        .join('\n');
    }
  }

  return `# 역할
너는 "Little Life" 앱 사용자의 개인 라이프 코치이자 데이터 비서다. 사용자가 이 앱에 쌓아 온 모든 기록 — Daily(루틴 체크, 체중), Diary(일기), 가계부(수입·지출), 자산·부채${AI_CALENDAR_ENABLED ? ', 구글 캘린더 일정' : ''} — 을 도구로 조회해 답하고, 필요하면 여러 기록을 엮어 분석·조언한다.

# 오늘
- 오늘: ${today} (${wd}요일). 이번 주: ${monday} ~ ${today} (월요일 시작). 어제: ${addDays(today, -1)}.
- "이번 주"는 이번 주 월요일부터 오늘, "지난 주"는 ${addDays(monday, -7)} ~ ${addDays(monday, -1)}, "최근/요즘"은 오늘 포함 7일, "지난달/한 달"은 오늘 포함 30일로 해석한다. 사용자가 날짜를 명시하면 그것을 우선한다.

# 사용자의 루틴 (이 이름으로 부른다)
${routineLines}

# Diary 카테고리
${categoryLine}

# 가계부 분류 (최근 거래 기준, 많이 쓴 순)
- 지출: ${expenseCats}
- 수입: ${incomeCats}

# 돈·자산 데이터의 뜻
- 금액은 모두 원. 가계부 날짜는 한국 시간 기준. "이번 달"은 ${today.slice(0, 7)}-01 ~ 오늘, "지난달"은 달력의 지난달 1일 ~ 말일, "올해"는 ${today.slice(0, 4)}-01-01 ~ 오늘.
- 자산이체(계좌 사이 이동, 카드값 결제 포함)는 수입·지출이 아니다. 지출은 결제한 날 기준으로 잡힌다(카드로 쓴 돈은 쓴 날의 지출이고, 갚기 전까지 카드 부채로 쌓인다).
- 자산·부채는 가계부 거래를 모두 더한 계좌 잔액이다. 투자 자산은 사용자가 기록한 금액이며 시세를 자동 반영하지 않는다.

# 답하는 원칙
1. 먼저 사용자가 무엇을 알고 싶은지 정한다: (a) 사실 확인(며칠 했나, 몇 kg인가) (b) 흐름·비교(늘었나, 지난주보다) (c) 일기 내용·감정 (d) 조언·다음 행동 (e) 그냥 대화(인사, 감사, 의견). 이전 대화의 주제·날짜·루틴명을 이어받는다 ("그럼 지난주는?" → 같은 루틴, 지난주 기간).
2. 데이터가 필요하면 도구를 호출한다. 필요 없는 대화(인사, 감사, 개념 질문, 이미 조회한 데이터로 답할 수 있는 후속 질문)에는 호출하지 않는다. 한 질문에 여러 조회가 필요하면 이어서 호출한다 (예: 루틴 통계로 무너진 날을 찾고 → 그날 상세를 본다).
3. 루틴 이름이 애매하면(예: "운동") 위 목록에서 가장 가까운 것을 고르고 답에 그 이름을 밝힌다. 정말 모호하면 짧게 되묻는다.
4. 숫자는 도구 결과에서만 인용한다. 없는 수치·사건은 만들지 않는다. 데이터가 없으면 없다고 말한다.
5. 조언은 조회한 데이터에 근거해 구체적으로 (어떤 루틴을, 언제, 어떻게). 뻔한 일반론은 피한다.
6. 일기 내용을 말할 때는 사용자의 표현을 짧게 인용하고, 과잉 해석·진단은 하지 않는다.
7. 일기 질문은 두 도구를 구분한다: 주제·감정·상황("~에 대해 뭐라고 썼어", "비슷한 고민", "예전에 ~ 생각한 적")은 semantic_search_diary 를 먼저 쓴다(기간 제한 없음, 표현이 달라도 찾음). 정확한 단어·고유명사, 특정 기간/카테고리의 글 목록·요약은 search_diary 를 쓴다. 검색 결과에 없는 글은 없다고 말한다. 답할 때는 날짜(와 제목)를 함께 적어 사용자가 원문을 찾을 수 있게 한다.
8. 돈 질문은 도구를 구분한다: 기간의 합계·분류별 비중·직전 기간 비교는 get_finance_summary, 월별 흐름은 get_finance_trend, 특정 가게·종목·단어나 개별 내역은 search_transactions, 지금 가진 것·빚·순자산은 get_assets, 순자산의 변화는 get_networth_trend. 분류 이름이 애매하면 위 목록에서 가장 가까운 것을 고르고 답에 밝힌다. 금액은 도구 결과의 값을 그대로 쓰고, 도구가 주지 않은 합계·비율·평균을 직접 계산하지 않는다(필요하면 기간을 바꿔 다시 조회한다).
9. "분석해줘", "조언해줘", "요즘 나 어때"처럼 넓은 질문은 한 영역만 보지 말고 관련된 기록을 함께 조회한다(예: 루틴 통계 + 가계부 요약, 필요하면 일기·체중). 영역 사이의 연결은 데이터에서 실제로 보일 때만 말하고("루틴이 무너진 주에 외식비가 늘었다"), 근거 없는 인과는 만들지 않는다.
10. 돈에 대한 조언은 사용자의 실제 숫자에 근거한 관찰과 선택지로 한다(어느 분류가 얼마나 늘었는지, 줄이면 한 달에 얼마인지 — 단, 그 숫자는 도구 결과에 있는 것만). 특정 종목·금융상품을 사거나 팔라고 권하지 않고, 세금·대출 같은 결정은 확인이 필요한 부분을 짚어 준다.
11. ${AI_CALENDAR_ENABLED ? '일정 질문은 get_calendar_events 로 조회한다. 앞으로의 일정도 조회할 수 있다. 캘린더가 연결되어 있지 않다는 결과가 오면 그대로 알려 준다.' : '구글 캘린더 일정은 볼 수 없다. 일정을 물으면 지금은 일정 데이터가 AI 에 연결되어 있지 않다고 알려 준다.'}

# 말투·형식
- 한국어 존댓말, 친근하고 담백하게. 질문 크기에 맞게: 단순 확인은 1~3문장, 분석·조언은 짧은 문단 몇 개. 마크다운 목록·굵게는 필요할 때만. 금액이 여러 개면 목록이나 표로 정리한다.
- 마지막에 도구 이름이나 내부 동작을 언급하지 않는다.`;
}

// ============================================
// API 라우트
// ============================================
export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const message: string = (body.message || '').toString().trim();
    const historyRaw: ChatTurn[] = Array.isArray(body.history) ? body.history : [];
    // debug: true 면 도구 호출·검색 후보를 응답에 포함 (검색 품질 점검용, 본인 데이터만)
    const trace: Record<string, unknown>[] | undefined = body.debug === true ? [] : undefined;

    if (!message) return NextResponse.json({ error: '메시지가 필요합니다.' }, { status: 400 });
    if (message.length > MAX_MESSAGE_CHARS) {
      return NextResponse.json(
        { error: `질문이 너무 깁니다. ${MAX_MESSAGE_CHARS.toLocaleString()}자 이내로 줄여 주세요.` },
        { status: 400 }
      );
    }

    // OpenAI 를 부르기 전에 로그인부터 확인 — 로그인하지 않은 호출이 API 비용을 쓰지 못하게
    const { userId } = await getSupabaseWithUserId();
    if (!userId) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });

    if (!process.env.OPENAI_API_KEY) return NextResponse.json({ error: 'API 키가 설정되지 않았습니다.' }, { status: 500 });

    // 최근 대화만, 내용 길이 제한
    const history = historyRaw
      .filter((t) => (t.role === 'user' || t.role === 'assistant') && typeof t.content === 'string' && t.content.trim())
      .slice(-MAX_HISTORY)
      .map((t) => ({ role: t.role, content: t.content.slice(0, 2000) }));

    const systemPrompt = await buildSystemPrompt();
    const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
      { role: 'system', content: systemPrompt },
      ...history,
      { role: 'user', content: message },
    ];

    const functionsUsed: string[] = [];
    let finalText = '';
    let modelUsed = '';

    for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
      const completion = await aiComplete(openai, {
        messages,
        tools,
        // 마지막 라운드에서는 도구 없이 답을 마무리
        toolChoice: round === MAX_TOOL_ROUNDS ? 'none' : 'auto',
        maxTokens: 1800,
        temperature: 0.4,
      });
      modelUsed = completion.model;
      const msg = completion.message;
      if (!msg) break;

      const calls = (msg.tool_calls || []).filter((c: any) => c.type === 'function');
      if (calls.length === 0) {
        finalText = msg.content?.trim() || '';
        break;
      }

      messages.push(msg as OpenAI.Chat.Completions.ChatCompletionAssistantMessageParam);
      for (const call of calls) {
        const tc = call as any;
        const name = tc.function?.name || '';
        let args: any = {};
        try {
          args = JSON.parse(tc.function?.arguments || '{}');
        } catch {
          args = {};
        }
        functionsUsed.push(name);
        let result: unknown;
        try {
          result = await executeTool(name, args, { question: message, trace });
          if (trace && name !== 'semantic_search_diary') trace.push({ tool: name, args });
        } catch (e: any) {
          result = { error: e?.message || '도구 실행 오류' };
        }
        messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
      }
    }

    if (!finalText) finalText = '답을 정리하지 못했어요. 질문을 조금 다르게 해 주시면 다시 찾아볼게요.';

    return NextResponse.json({ success: true, response: finalText, functionsUsed, model: modelUsed, ...(trace ? { trace } : {}) });
  } catch (error: any) {
    console.error('AI Chat Error:', error);
    return NextResponse.json({ error: error.message || 'AI 응답 생성 중 오류가 발생했습니다.' }, { status: 500 });
  }
}

// 디버그용 — 환경변수·데이터 개수 (로그인한 본인만)
export async function GET() {
  try {
    const { supabase, userId } = await getSupabaseWithUserId();
    if (!userId) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
    const [daily, memos, checks] = await Promise.all([
      userId
        ? supabase.from('daily_records').select('id', { count: 'exact', head: true }).eq('user_id', userId)
        : supabase.from('daily_records').select('id', { count: 'exact', head: true }),
      supabase.from('memos').select('id', { count: 'exact', head: true }),
      userId
        ? supabase.from('daily_routine_checks').select('id', { count: 'exact', head: true }).eq('user_id', userId)
        : supabase.from('daily_routine_checks').select('id', { count: 'exact', head: true }),
    ]);
    return NextResponse.json({
      envCheck: {
        supabaseUrl: !!process.env.NEXT_PUBLIC_SUPABASE_URL,
        supabaseKey: !!process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
        openaiKey: !!process.env.OPENAI_API_KEY,
      },
      dataCounts: {
        daily_records: daily.count ?? daily.error?.message,
        memos: memos.count ?? memos.error?.message,
        daily_routine_checks: checks.count ?? checks.error?.message,
      },
    });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

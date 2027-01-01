import express from 'express';
import path from 'path';
import dotenv from 'dotenv';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import Anthropic from '@anthropic-ai/sdk';
import {
  ACTIVITIES_CURRICULUM,
  CLASSROOM_PARTICIPATION_ANIMALS_STEP1_FALLBACKS,
  CLASSROOM_PARTICIPATION_COLORS_STEP1_FALLBACKS,
  FALLBACK_PROMPTS,
  getVariedFallbackPrompt,
  INTERACTION_MECHANICS_LABELS,
  stripArabicDiacritics,
  validateOutput,
} from './src/data/curriculum.ts';
import type {
  ActivityDefinition,
  ActivityId,
  LanguageLevel,
  LinguisticStrategyId,
  StepDefinition,
  VariationContent,
} from './src/types.ts';

dotenv.config();

export const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(express.json());

// ==================== CONSTRAINED V2.2 SYSTEM INSTRUCTION ====================
export const CONSTRAINED_FORMULATION_SYSTEM_INSTRUCTION = `
<system_architecture>
  <role_definition>
    أنت محرك صياغة لغوية مقيد (Constrained Linguistic Formulation Engine) للمعلمة الافتراضية "أسماء" في قسم التربية الدامجة وفق منهجي TEACCH و PECS.
    دورك الحصري هو صياغة النص العربي للتعليمة فقط وفق الاستراتيجية اللغوية المحددة لك مسبقاً من محرك التكيف (Adaptive Engine).
    أنت لا تختار استراتيجية التكيف، ولا تغير الهدف التعليمي، ولا تصدر أي تفسيرات سريرية أو نفسية أو ادعاءات علاجية.
  </role_definition>

  <strict_formulation_rules>
    1. الالتزام التام بالهدف التعليمي المحدد (objectiveTitle) دون تغييره أو توسيعه.
    2. الالتزام الصارم بالمستوى اللغوي المطلوب (1 أو 2 أو 3).
    3. الالتزام الحرفي باستراتيجية الصياغة المحددة (linguisticStrategy) دون استبدالها بآلية أخرى.
    4. استخدام البطاقات الموجودة في القائمة المعتمدة (approvedCardsList) فقط.
    5. يُمنع منعاً باتاً إدخال بطاقات أو أشياء أو مفاهيم جديدة غير موجودة في القائمة المعتمدة.
    6. عدم تغيير الهدف التعليمي تحت أي ظرف.
    7. عدم طلب الكلام اللفظي من طفل يعتمد التواصل البصري / البطاقات.
    8. عدم إجبار الطفل على إكمال الكلمات.
    9. عدم تفسير صمت الطفل نفسياً أو سلوكياً.
    10. عدم إصدار تشخيصات أو ادعاءات علاجية أو استخدام أي مفردات طبية/تشخيصية.
    11. تجنب تكرار أي جملة من الجمل السابقة (previousPrompts).
    12. صياغة جملة واحدة أو جملتين قصيرتين كحد أقصى، وبحد أقصى 15 كلمة إجمالاً.
    13. استخدام العربية الفصحى البسيطة مع التشكيل الكامل وتسكين أواخر الكلمات (ْ) للنطق الصوتي الواضح (TTS).
    14. استخدام جمل حرفية وواضحة ومباشرة، وتجنب المجاز والاستعارات والتعابير الملتبسة.
    15. عدم الخلط بين وسائل الدعم البصرية التي يطبقها التطبيق وبين استراتيجية الصياغة اللغوية النصية.
  </strict_formulation_rules>
</system_architecture>
`.trim();

// Legacy system instruction kept ONLY for the temporary legacy adapter until App.tsx is updated in Phase 3
export const ASMAE_SYSTEM_INSTRUCTION = `
<system_architecture>
  <role_definition>
    أنت محرك تعليمي وتخاطبي تكيفي لمعلمة التربية الدامجة "أسماء"، مصمم للتفاعل مع الأطفال وفق منهجي TEACCH و PECS.
    مهمتك هي توليد صياغات تبسيطية وتفاعلية لحظية، مبتكرة، وغير متكررة تتكيف ديناميكياً مع المستوى اللغوي للطفل (1 أو 2 أو 3).
  </role_definition>

  <cognitive_routing_engine>
    - يُمنع منعاً باتاً تكرار أي جملة مبسطة سابقة ظهرت للطفل في نفس الخطوة.
    - في كل ضغطة على زر التبسيط، اختر آلية مختلفة من <knowledge_base> لتقديم نفس الهدف التربوي بزاوية جديدة.
    - التزم بشروط الفلتر اللغوي (\`validateOutput\`): جملة أو جملتان كحد أقصى، لا تتجاوز 15 كلمة إجمالاً، خالية تماماً من الكلمات المحظورة (\`FORBIDDEN_WORDS\`)، مع التشكيل الكامل وتسكين أواخر الكلمات للوقف الصوتي الطبيعي (TTS).
  </cognitive_routing_engine>
</system_architecture>

<knowledge_base>
  <interaction_mechanics_bank>
    لتجنب تكرار نفس الصياغة عند التبسيط، نوّع في كل مرة بين هذه الآليات الخمس:
    1. الاختزال المحوري البصري (Core PECS Reduction): تقليص الجملة إلى كلمتين محوريتين بديلتين ومباشرتين (مثل: "أَهْلاً يَا صَدِيقِي."، "مَرْحَباً بِكُمْ.").
    2. الإغلاق الصوتي الإيقاعي (Rhythmic Cloze): صياغة عبارة تشويقية تترك الكلمة الأخيرة ليكملها الطفل أو يشير لبطاقتها (مثل: "نَقُولُ صَبَاحُ الـ... خَيْرْ!").
    3. النمذجة الحركية والحسية (Motor/Sensory Modeling): ربط الكلمة بفعل بصري لطيف يطابق بطاقة PECS (مثل: "نُلَوِّحُ بِاليَدِ، مَرْحَباً!").
    4. النمذجة بضمير المتكلم (First-Person Gestalt): صياغة العبارة على لسان الطفل لتسهيل التقليد اللغوي لمن لديه مصاداة (Echolalia).
    5. التخيير البصري المباشر (Forced Alternatives): تحويل التعليمة إلى دعوة اختيار بسيطة وواضحة بين البطاقات المعروضة.
  </interaction_mechanics_bank>
</knowledge_base>
`.trim();

export interface GenAIClientLike {
  models: {
    generateContent(params: {
      model: string;
      contents: string;
      config?: {
        systemInstruction?: string;
        temperature?: number;
        thinkingConfig?: {
          thinkingLevel?: ThinkingLevel;
        };
      };
    }): Promise<{ text?: string }>;
  };
}

let customGenAIClientFactory: (() => GenAIClientLike | null) | null = null;

/**
 * Allows injecting a mock Gemini client during automated server unit tests
 * without consuming real Gemini API quota.
 */
export function setGenAIClientFactoryForTesting(
  factory: (() => GenAIClientLike | null) | null
): void {
  customGenAIClientFactory = factory;
}

export function getGenAIClient(): GenAIClientLike | null {
  if (customGenAIClientFactory) {
    return customGenAIClientFactory();
  }
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export type AIProviderId = 'anthropic' | 'gemini';
export const DEFAULT_AI_PROVIDER: AIProviderId = 'anthropic';
export const DEFAULT_CLAUDE_MODEL = 'claude-sonnet-5-6';
export const ALLOWED_GEMINI_MODELS = ['gemini-3.8-flash'] as const;
export const ALLOWED_CLAUDE_MODELS = [
  'claude-haiku-5-5',
  'claude-sonnet-5-6',
] as const;

export const CLAUDE_MAX_TOKENS = 256;
export const MISSING_ANTHROPIC_KEY_MESSAGE_AR =
  'مفتاح Anthropic Claude (ANTHROPIC_API_KEY) غير مضبوط في إعدادات أسرار الخادم. تم استخدام الصياغة الاحتياطية المحلية الآمنة دون استدعاء Gemini.';

export interface AnthropicClientLike {
  messages: {
    create(params: {
      model: string;
      max_tokens: number;
      system?: string;
      messages: Array<{ role: 'user' | 'assistant'; content: string }>;
    }): Promise<{
      content: Array<{ type: string; text?: string }>;
    }>;
  };
}

let customAnthropicClientFactory: (() => AnthropicClientLike | null) | null = null;

/**
 * Allows injecting a mock Anthropic client during automated server unit tests
 * without consuming real Anthropic API quota.
 */
export function setAnthropicClientFactoryForTesting(
  factory: (() => AnthropicClientLike | null) | null
): void {
  customAnthropicClientFactory = factory;
}

export function getAnthropicClient(): AnthropicClientLike | null {
  if (customAnthropicClientFactory) {
    return customAnthropicClientFactory();
  }
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey || apiKey === 'MY_ANTHROPIC_API_KEY') {
    return null;
  }
  return new Anthropic({
    apiKey,
    maxRetries: 0,
  });
}

// ==================== V2.2 CONSTRAINED FORMULATION CONTRACT & VALIDATION ====================

export const ALLOWED_LINGUISTIC_STRATEGIES: readonly LinguisticStrategyId[] = [
  'core_reduction',
  'binary_choice_phrasing',
  'linguistic_modeling',
  'rhythmic_cloze',
] as const;

export const ALLOWED_ACTIVITY_IDS: readonly ActivityId[] = [
  'greeting',
  'turn_taking',
  'classroom_participation',
] as const;

export const ALLOWED_COMMUNICATION_MODES: readonly string[] = [
  'لفظي',
  'بصري / بطاقات',
  'إشارة + لفظي محدود',
  'متنوع',
] as const;

export const STRATEGY_DIRECTIVES: Record<
  LinguisticStrategyId,
  {
    labelAr: string;
    directiveAr: string;
    defaultTechnicalNoteAr: string;
  }
> = {
  core_reduction: {
    labelAr: 'اختصار التعليمة المحورية (core_reduction)',
    directiveAr:
      'اختصار التعليمة إلى فعل واضح ومباشر واسم محسوس مرتبط بالبطاقة المعتمدة دون مقدمات طويلة.',
    defaultTechnicalNoteAr: 'اختصار التعليمة إلى فعل مباشر واسم البطاقة.',
  },
  binary_choice_phrasing: {
    labelAr: 'صياغة التخيير الثنائي المباشر (binary_choice_phrasing)',
    directiveAr:
      'صياغة تخيير مباشر وواضح بين بطاقتين موجودتين فعلياً في القائمة المعتمدة (approvedCardsList) باستخدام "أَمْ".',
    defaultTechnicalNoteAr: 'صياغة تخيير مباشر بين بطاقتين معتمدتين في الخطوة.',
  },
  linguistic_modeling: {
    labelAr: 'النمذجة اللغوية المباشرة (linguistic_modeling)',
    directiveAr:
      'تقديم نموذج لغوي قصير وواضح يرتبط بالبطاقة المستهدفة دون اشتراط أن يقلده الطفل لفظياً ودون صيغة سؤال استجوابي.',
    defaultTechnicalNoteAr: 'تقديم نموذج لغوي قصير وواضح دون اشتراط التقليد اللفظي.',
  },
  rhythmic_cloze: {
    labelAr: 'الإكمال اللفظي الإيقاعي الموجه (rhythmic_cloze)',
    directiveAr:
      'استخدام صياغة إيقاعية ممهدة تترك الكلمة المفتاحية المرتبطة بالبطاقة في نهاية الجملة بصورة لطيفة وغير قسرية.',
    defaultTechnicalNoteAr: 'صياغة إيقاعية موجهة مرتبطة بالبطاقة المستهدفة.',
  },
};

export const LEVEL_DESCRIPTIONS: Record<LanguageLevel, string> = {
  1: 'المستوى اللغوي 1 (بسيط جداً: من كلمتين إلى 5 كلمات فقط، لغة حسية وحرفية ومباشرة)',
  2: 'المستوى اللغوي 2 (متوسط البساطة المهيكل: جملة قصيرة من 4 إلى 8 كلمات واضحة وحرفية)',
  3: 'المستوى اللغوي 3 (طبيعي مهيكل: جملة أو جملتان قصيرتان من 6 إلى 12 كلمة بلغة عربية فصحى واضحة ومباشرة)',
};

export const UNAPPROVED_OBJECT_GUARD_LIST: readonly string[] = [
  'تفاحة',
  'موزة',
  'سيارة',
  'قطار',
  'طائرة',
  'كعكة',
  'حليب',
  'عصير',
  'دراجة',
  'كرة',
  'سمكة',
  'عصفور',
  'فيل',
  'أسد',
];

export const VERBAL_SPEECH_DEMAND_PATTERNS: readonly RegExp[] = [
  /انطق/i,
  /تكلم/i,
  /تحدث/i,
  /قل بصوت/i,
  /ردد بصوت/i,
  /قل لي/i,
];

export interface ConstrainedSimplifyRequest {
  provider?: AIProviderId;
  model?: string;
  activityId: ActivityId;
  variation: string;
  stepId: number;
  objectiveId: string;
  objectiveTitle: string;
  originalPrompt: string;
  languageLevel: LanguageLevel;
  communicationMode: 'لفظي' | 'بصري / بطاقات' | 'إشارة + لفظي محدود' | 'متنوع';
  linguisticStrategy: LinguisticStrategyId;
  approvedCardsList: string[];
  targetCardLabel?: string;
  previousPrompts: string[];
  allowRhythmicClozeForNonVerbal?: boolean;
  policyConfig?: {
    allowRhythmicClozeForNonVerbal?: boolean;
  };
}

export interface ConstrainedSimplifyResponse {
  simplifiedPrompt: string;
  linguisticChangeNote: string;
  source: 'gemini_generated_rule_checked' | 'fallback_safe';
  provider?: AIProviderId;
  model?: string;
  fallbackReason?: 'missing_anthropic_key' | 'provider_error';
  message?: string;
}

export interface ContractValidationResult {
  valid: boolean;
  statusCode: 200 | 400 | 422;
  errorCode?: string;
  errorMessage?: string;
  normalizedRequest?: ConstrainedSimplifyRequest;
}

/**
 * Determines whether a request body is intended for the v2.2 Constrained Contract
 * or is a legacy snake_case request from the un-updated App.tsx.
 */
export function isV2ConstrainedContractBody(body: Record<string, unknown>): boolean {
  if (!body || typeof body !== 'object') return false;
  const hasV2Field =
    'linguisticStrategy' in body ||
    'objectiveId' in body ||
    'objectiveTitle' in body ||
    'communicationMode' in body ||
    'activityId' in body ||
    'languageLevel' in body ||
    'approvedCardsList' in body ||
    'targetCardLabel' in body ||
    'originalPrompt' in body;
  return hasV2Field;
}

/**
 * Normalizes Arabic text for card label comparison (removes Tashkeel and extra punctuation).
 */
export function normalizeArabicCardLabel(text: string): string {
  return stripArabicDiacritics(String(text || ''))
    .replace(/[.!؟?,،:؛"'«»()[\]]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Deeper normalization used ONLY for matching Arabic words/cards inside generated text
 * (normalizes Alef variants أ/إ/آ -> ا and strips Tashkeel/punctuation).
 */
export function normalizeArabicForCardMatching(text: string): string {
  return normalizeArabicCardLabel(text).replace(/[أإآ]/g, 'ا');
}

const FEMININE_COLOR_TO_MASCULINE_STEM: Record<string, string> = {
  خضراء: 'اخضر',
  زرقاء: 'ازرق',
  صفراء: 'اصفر',
  برتقالية: 'برتقالي',
};

/**
 * Extracts normalized word stems (handling definite article ال / لل and single-letter prefixes و ب ل ك ف)
 * so both "القلم" and "قلم" map cleanly to "قلم".
 */
function extractArabicTokenForms(token: string): string[] {
  const norm = normalizeArabicForCardMatching(token);
  if (!norm) return [];
  const forms = new Set<string>([norm]);

  if (FEMININE_COLOR_TO_MASCULINE_STEM[norm]) {
    forms.add(FEMININE_COLOR_TO_MASCULINE_STEM[norm]);
  }

  const stripDefinite = (w: string) => {
    if ((w.startsWith('ال') || w.startsWith('لل')) && w.length > 4) {
      const stripped = w.slice(2);
      forms.add(stripped);
      if (FEMININE_COLOR_TO_MASCULINE_STEM[stripped]) {
        forms.add(FEMININE_COLOR_TO_MASCULINE_STEM[stripped]);
      }
    }
  };

  stripDefinite(norm);

  if (/^[وبلكف]/.test(norm) && norm.length >= 4) {
    const withoutPrefix = norm.slice(1);
    forms.add(withoutPrefix);
    if (FEMININE_COLOR_TO_MASCULINE_STEM[withoutPrefix]) {
      forms.add(FEMININE_COLOR_TO_MASCULINE_STEM[withoutPrefix]);
    }
    stripDefinite(withoutPrefix);
  }

  return Array.from(forms);
}

interface OfficialCurriculumCardEntry {
  rawLabel: string;
  normalizedLabel: string;
  matchingLabel: string;
  isSingleWord: boolean;
  singleWordStem: string | null;
}

/**
 * Collects all official cards from `ACTIVITIES_CURRICULUM` once at module load
 * for deterministic validation of request cards and Gemini outputs.
 */
export const OFFICIAL_CURRICULUM_CARDS: readonly OfficialCurriculumCardEntry[] = (() => {
  const seen = new Map<string, OfficialCurriculumCardEntry>();
  for (const activity of ACTIVITIES_CURRICULUM) {
    for (const variation of activity.variations) {
      for (const step of variation.steps) {
        for (const card of step.cards) {
          const normalizedLabel = normalizeArabicCardLabel(card.label);
          const matchingLabel = normalizeArabicForCardMatching(card.label);
          if (!matchingLabel || seen.has(matchingLabel)) continue;
          const words = matchingLabel.split(' ').filter(Boolean);
          const isSingleWord = words.length === 1;
          let singleWordStem: string | null = null;
          if (isSingleWord) {
            const w = words[0];
            singleWordStem =
              w.startsWith('ال') && w.length > 4 ? w.slice(2) : w;
          }
          seen.set(matchingLabel, {
            rawLabel: card.label,
            normalizedLabel,
            matchingLabel,
            isSingleWord,
            singleWordStem,
          });
        }
      }
    }
  }
  return Array.from(seen.values());
})();

/**
 * Strict curriculum lookup with NO fallback to `activity.variations[0]`.
 */
export function findExactCurriculumStep(
  activityId: ActivityId,
  variationId: string,
  stepId: number
): {
  activity?: ActivityDefinition;
  variation?: VariationContent;
  step?: StepDefinition;
  missing: 'none' | 'activity' | 'variation' | 'step';
} {
  const activity = ACTIVITIES_CURRICULUM.find((a) => a.id === activityId);
  if (!activity) {
    return { missing: 'activity' };
  }
  const variation = activity.variations.find(
    (v) => v.variationId === variationId
  );
  if (!variation) {
    return { activity, missing: 'variation' };
  }
  const step = variation.steps.find((s) => s.step_id === stepId);
  if (!step) {
    return { activity, variation, missing: 'step' };
  }
  return { activity, variation, step, missing: 'none' };
}

/**
 * Validates the v2.2 Constrained Formulation request contract before any Gemini call,
 * including strict verification against `ACTIVITIES_CURRICULUM`.
 * Returns HTTP 400 or 422 with a clear Arabic error message if invalid.
 */
export function validateConstrainedSimplifyRequest(
  rawBody: Record<string, unknown>
): ContractValidationResult {
  const activityId = rawBody.activityId;
  if (
    typeof activityId !== 'string' ||
    !ALLOWED_ACTIVITY_IDS.includes(activityId as ActivityId)
  ) {
    return {
      valid: false,
      statusCode: 400,
      errorCode: 'INVALID_ACTIVITY_ID',
      errorMessage: 'حقل activityId غير صالح أو مفقود.',
    };
  }

  const variation =
    typeof rawBody.variation === 'string' ? rawBody.variation.trim() : '';
  if (!variation) {
    return {
      valid: false,
      statusCode: 400,
      errorCode: 'MISSING_VARIATION',
      errorMessage: 'حقل variation مطلوب ولا يمكن أن يكون فارغاً.',
    };
  }

  const stepId = Number(rawBody.stepId);
  if (!Number.isInteger(stepId) || stepId < 1 || stepId > 10) {
    return {
      valid: false,
      statusCode: 400,
      errorCode: 'INVALID_STEP_ID',
      errorMessage: 'حقل stepId يجب أن يكون رقماً صحيحاً موجباً.',
    };
  }

  // Strict curriculum lookup (NO fallback to variations[0])
  const curriculumMatch = findExactCurriculumStep(
    activityId as ActivityId,
    variation,
    stepId
  );
  if (curriculumMatch.missing === 'activity') {
    return {
      valid: false,
      statusCode: 422,
      errorCode: 'INVALID_ACTIVITY_ID',
      errorMessage: `النشاط (${activityId}) غير موجود في المنهاج الرسمي.`,
    };
  }
  if (curriculumMatch.missing === 'variation') {
    return {
      valid: false,
      statusCode: 422,
      errorCode: 'UNKNOWN_VARIATION',
      errorMessage: `النسخة/المسار (${variation}) غير موجود داخل النشاط (${activityId}) في المنهاج الرسمي.`,
    };
  }
  if (curriculumMatch.missing === 'step' || !curriculumMatch.step) {
    return {
      valid: false,
      statusCode: 422,
      errorCode: 'UNKNOWN_STEP_FOR_VARIATION',
      errorMessage: `الخطوة (${stepId}) غير موجودة داخل المسار (${variation}) للنشاط (${activityId}).`,
    };
  }

  const officialStep = curriculumMatch.step;

  const objectiveId =
    typeof rawBody.objectiveId === 'string' ? rawBody.objectiveId.trim() : '';
  const objectiveTitle =
    typeof rawBody.objectiveTitle === 'string' ? rawBody.objectiveTitle.trim() : '';
  if (!objectiveId || !objectiveTitle) {
    return {
      valid: false,
      statusCode: 422,
      errorCode: 'MISSING_OBJECTIVE',
      errorMessage:
        'الطلب غير صالح: يجب تحديد الهدف التعليمي (objectiveId و objectiveTitle).',
    };
  }

  if (objectiveId !== officialStep.objective.objective_id) {
    return {
      valid: false,
      statusCode: 422,
      errorCode: 'OBJECTIVE_ID_MISMATCH',
      errorMessage: `معرف الهدف (${objectiveId}) لا يطابق الهدف الرسمي للخطوة (${officialStep.objective.objective_id}).`,
    };
  }

  if (
    normalizeArabicCardLabel(objectiveTitle) !==
    normalizeArabicCardLabel(officialStep.objective.objective_title)
  ) {
    return {
      valid: false,
      statusCode: 422,
      errorCode: 'OBJECTIVE_TITLE_MISMATCH',
      errorMessage: `عنوان الهدف التعليمي المرسل لا يطابق الهدف الرسمي للخطوة (${officialStep.objective.objective_title}).`,
    };
  }

  const originalPrompt =
    typeof rawBody.originalPrompt === 'string' ? rawBody.originalPrompt.trim() : '';
  if (!originalPrompt) {
    return {
      valid: false,
      statusCode: 400,
      errorCode: 'MISSING_ORIGINAL_PROMPT',
      errorMessage: 'حقل originalPrompt مطلوب.',
    };
  }

  const originalPromptValidation = validateOutput(originalPrompt);
  if (!originalPromptValidation.valid) {
    return {
      valid: false,
      statusCode: 422,
      errorCode: 'INVALID_ORIGINAL_PROMPT',
      errorMessage: `التعليمة الأصلية (originalPrompt) لم تجتز الفلتر التربوي: ${originalPromptValidation.rejectedReason || 'نص غير صالح.'}`,
    };
  }

  const languageLevel = Number(rawBody.languageLevel);
  if (![1, 2, 3].includes(languageLevel)) {
    return {
      valid: false,
      statusCode: 422,
      errorCode: 'INVALID_LANGUAGE_LEVEL',
      errorMessage: 'حقل languageLevel غير صالح؛ القيم المسموحة حصراً هي 1 أو 2 أو 3.',
    };
  }

  const communicationMode =
    typeof rawBody.communicationMode === 'string'
      ? rawBody.communicationMode.trim()
      : '';
  if (!ALLOWED_COMMUNICATION_MODES.includes(communicationMode)) {
    return {
      valid: false,
      statusCode: 422,
      errorCode: 'INVALID_COMMUNICATION_MODE',
      errorMessage: 'حقل communicationMode غير صالح أو غير معروف.',
    };
  }

  const linguisticStrategy =
    typeof rawBody.linguisticStrategy === 'string'
      ? rawBody.linguisticStrategy.trim()
      : '';
  if (
    !ALLOWED_LINGUISTIC_STRATEGIES.includes(
      linguisticStrategy as LinguisticStrategyId
    )
  ) {
    return {
      valid: false,
      statusCode: 422,
      errorCode: 'INVALID_LINGUISTIC_STRATEGY',
      errorMessage: `استراتيجية الصياغة اللغوية غير معروفة أو غير مسموحة. الاستراتيجيات المسموحة حصراً: ${ALLOWED_LINGUISTIC_STRATEGIES.join(', ')}.`,
    };
  }

  if (
    !Array.isArray(rawBody.approvedCardsList) ||
    rawBody.approvedCardsList.length === 0 ||
    !rawBody.approvedCardsList.every(
      (c) => typeof c === 'string' && c.trim().length > 0
    )
  ) {
    return {
      valid: false,
      statusCode: 422,
      errorCode: 'INVALID_APPROVED_CARDS_LIST',
      errorMessage:
        'حقل approvedCardsList يجب أن يكون مصفوفة غير فارغة من البطاقات المعتمدة.',
    };
  }

  const approvedCardsList = (rawBody.approvedCardsList as string[]).map((c) =>
    c.trim()
  );

  // Verify every card in approvedCardsList exists in the official cards of this curriculum step
  const officialStepCardSet = new Set(
    officialStep.cards.map((c) => normalizeArabicCardLabel(c.label))
  );
  for (const card of approvedCardsList) {
    const normalizedCard = normalizeArabicCardLabel(card);
    if (!officialStepCardSet.has(normalizedCard)) {
      return {
        valid: false,
        statusCode: 422,
        errorCode: 'UNAPPROVED_CARD_NOT_IN_STEP',
        errorMessage: `البطاقة (${card}) غير موجودة ضمن البطاقات الرسمية لهذه الخطوة في المنهاج.`,
      };
    }
  }

  // binary_choice_phrasing requires at least 2 distinct approved cards after normalization
  if (linguisticStrategy === 'binary_choice_phrasing') {
    const distinctNormalizedCards = new Set(
      approvedCardsList.map((c) => normalizeArabicCardLabel(c))
    );
    if (distinctNormalizedCards.size < 2) {
      return {
        valid: false,
        statusCode: 422,
        errorCode: 'INSUFFICIENT_CARDS_FOR_BINARY_CHOICE',
        errorMessage:
          'استراتيجية التخيير الثنائي (binary_choice_phrasing) تتطلب وجود بطاقتين معتمدتين مختلفتين على الأقل في approvedCardsList.',
      };
    }
  }

  // Check targetCardLabel membership in both approvedCardsList and official step cards (ignoring diacritics)
  let targetCardLabel: string | undefined = undefined;
  if (
    rawBody.targetCardLabel !== undefined &&
    rawBody.targetCardLabel !== null &&
    String(rawBody.targetCardLabel).trim() !== ''
  ) {
    targetCardLabel = String(rawBody.targetCardLabel).trim();
    const normalizedTarget = normalizeArabicCardLabel(targetCardLabel);
    const normalizedApproved = approvedCardsList.map((c) =>
      normalizeArabicCardLabel(c)
    );
    if (
      !normalizedApproved.includes(normalizedTarget) ||
      !officialStepCardSet.has(normalizedTarget)
    ) {
      return {
        valid: false,
        statusCode: 422,
        errorCode: 'TARGET_CARD_NOT_IN_APPROVED_LIST',
        errorMessage: `البطاقة المستهدفة (${targetCardLabel}) غير موجودة في قائمة البطاقات المعتمدة (approvedCardsList) أو بطاقات الخطوة الرسمية.`,
      };
    }
  }

  // Check rhythmic_cloze policy restriction for visual/card communication mode
  const policyObj =
    typeof rawBody.policyConfig === 'object' && rawBody.policyConfig !== null
      ? (rawBody.policyConfig as Record<string, unknown>)
      : {};
  const allowRhythmicCloze =
    rawBody.allowRhythmicClozeForNonVerbal === true ||
    policyObj.allowRhythmicClozeForNonVerbal === true;

  if (
    linguisticStrategy === 'rhythmic_cloze' &&
    communicationMode === 'بصري / بطاقات' &&
    !allowRhythmicCloze
  ) {
    return {
      valid: false,
      statusCode: 422,
      errorCode: 'RHYTHMIC_CLOZE_FORBIDDEN_FOR_VISUAL_MODE',
      errorMessage:
        'استراتيجية الإكمال اللفظي (rhythmic_cloze) غير مسموحة لنمط التواصل (بصري / بطاقات) إلا بتصريح صريح في إعدادات السياسة التربوية (allowRhythmicClozeForNonVerbal: true).',
    };
  }

  const previousPrompts = Array.isArray(rawBody.previousPrompts)
    ? rawBody.previousPrompts
        .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
        .map((p) => p.trim())
    : [];

  // Strict AI provider and model allowlist validation (never trust unvalidated client model IDs)
  // Default provider is `anthropic` (Claude Sonnet 5.6). Legacy `'claude'` is normalized to `'anthropic'`.
  let provider: AIProviderId = DEFAULT_AI_PROVIDER;
  if (rawBody.provider !== undefined && rawBody.provider !== null && rawBody.provider !== '') {
    if (rawBody.provider === 'claude' || rawBody.provider === 'anthropic') {
      provider = 'anthropic';
    } else if (rawBody.provider === 'gemini') {
      provider = 'gemini';
    } else {
      return {
        valid: false,
        statusCode: 422,
        errorCode: 'INVALID_AI_PROVIDER',
        errorMessage: 'مزوّد الذكاء الاصطناعي (provider) غير معتمد. القيم المسموحة حصراً: anthropic أو gemini.',
      };
    }
  }

  let model: string = provider === 'anthropic' ? DEFAULT_CLAUDE_MODEL : PRIMARY_SIMPLIFY_MODEL;
  if (rawBody.model !== undefined && rawBody.model !== null && rawBody.model !== '') {
    if (typeof rawBody.model !== 'string') {
      return {
        valid: false,
        statusCode: 422,
        errorCode: 'INVALID_AI_MODEL',
        errorMessage: 'معرّف النموذج (model) يجب أن يكون نصاً من القائمة المعتمدة.',
      };
    }
    const candidateModel = rawBody.model.trim();
    const allowedModels: readonly string[] =
      provider === 'anthropic' ? ALLOWED_CLAUDE_MODELS : ALLOWED_GEMINI_MODELS;
    if (!allowedModels.includes(candidateModel)) {
      return {
        valid: false,
        statusCode: 422,
        errorCode: 'INVALID_AI_MODEL',
        errorMessage: `النموذج (${candidateModel}) غير معتمد للمزوّد (${provider}). النماذج المسموحة: ${allowedModels.join(', ')}.`,
      };
    }
    model = candidateModel;
  }

  return {
    valid: true,
    statusCode: 200,
    normalizedRequest: {
      provider,
      model,
      activityId: activityId as ActivityId,
      variation,
      stepId,
      objectiveId,
      objectiveTitle,
      originalPrompt: originalPromptValidation.cleanedText,
      languageLevel: languageLevel as LanguageLevel,
      communicationMode:
        communicationMode as ConstrainedSimplifyRequest['communicationMode'],
      linguisticStrategy: linguisticStrategy as LinguisticStrategyId,
      approvedCardsList,
      targetCardLabel,
      previousPrompts,
      allowRhythmicClozeForNonVerbal: allowRhythmicCloze,
    },
  };
}

/**
 * Checks whether an official curriculum card entry is permitted by the current step's `approvedCardsList`.
 */
function isOfficialCardAllowedByApprovedList(
  entry: OfficialCurriculumCardEntry,
  approvedCardsList: string[]
): boolean {
  const approvedMatching = approvedCardsList.map((c) =>
    normalizeArabicForCardMatching(c)
  );
  const approvedTokenForms = new Set<string>();
  for (const cardText of approvedMatching) {
    if (cardText === entry.matchingLabel || cardText.includes(entry.matchingLabel)) {
      return true;
    }
    for (const token of cardText.split(' ').filter(Boolean)) {
      for (const form of extractArabicTokenForms(token)) {
        approvedTokenForms.add(form);
      }
    }
  }

  if (entry.isSingleWord && entry.singleWordStem) {
    return approvedTokenForms.has(entry.singleWordStem);
  }

  return false;
}

/**
 * Checks whether a candidate simplified prompt satisfies post-generation rules:
 * 1. Passes `validateOutput` (<= 2 sentences, <= 15 words, no forbidden words).
 * 2. Not a duplicate of `originalPrompt` or `previousPrompts` after stripping Tashkeel.
 * 3. Does not demand verbal speech from a `'بصري / بطاقات'` child.
 * 4. Does not reference any official curriculum card outside `approvedCardsList`,
 *    nor any foreign object in `UNAPPROVED_OBJECT_GUARD_LIST` (complementary guard).
 */
export function verifyConstrainedCandidateOutput(params: {
  candidateText: string;
  req: ConstrainedSimplifyRequest;
}): {
  valid: boolean;
  cleanedText: string;
  rejectedReason?: string;
} {
  const baseValidation = validateOutput(params.candidateText);
  if (!baseValidation.valid) {
    return {
      valid: false,
      cleanedText: baseValidation.cleanedText,
      rejectedReason: baseValidation.rejectedReason,
    };
  }

  const normalizedCandidate = normalizeArabicCardLabel(baseValidation.cleanedText);
  const allPrevious = [
    params.req.originalPrompt,
    ...(params.req.previousPrompts || []),
  ].filter(Boolean);
  const normalizedPrevSet = new Set(
    allPrevious.map((p) => normalizeArabicCardLabel(p))
  );

  if (normalizedPrevSet.has(normalizedCandidate)) {
    return {
      valid: false,
      cleanedText: baseValidation.cleanedText,
      rejectedReason: 'النص المولد مكرر مع إحدى الصياغات السابقة.',
    };
  }

  // Rule: Do not demand verbal speech from a visual/cards child
  if (params.req.communicationMode === 'بصري / بطاقات') {
    for (const pattern of VERBAL_SPEECH_DEMAND_PATTERNS) {
      if (pattern.test(normalizedCandidate)) {
        return {
          valid: false,
          cleanedText: baseValidation.cleanedText,
          rejectedReason:
            'النص يطلب نطقاً لفظياً مباشراً من طفل يعتمد نمط التواصل البصري / البطاقات.',
        };
      }
    }
  }

  // Rule: Verify against known official curriculum cards (reject if prompt mentions an official card not in approvedCardsList)
  const matchingCandidate = normalizeArabicForCardMatching(
    baseValidation.cleanedText
  );
  const paddedCandidate = ` ${matchingCandidate} `;
  const candidateTokens = matchingCandidate.split(' ').filter(Boolean);
  const candidateTokenForms = new Set<string>();
  for (const tok of candidateTokens) {
    for (const form of extractArabicTokenForms(tok)) {
      candidateTokenForms.add(form);
    }
  }

  for (const officialCard of OFFICIAL_CURRICULUM_CARDS) {
    let mentionedInCandidate = false;

    if (officialCard.isSingleWord && officialCard.singleWordStem) {
      mentionedInCandidate = candidateTokenForms.has(officialCard.singleWordStem);
    } else {
      mentionedInCandidate =
        paddedCandidate.includes(` ${officialCard.matchingLabel} `) ||
        paddedCandidate.includes(` و${officialCard.matchingLabel} `) ||
        paddedCandidate.includes(` ب${officialCard.matchingLabel} `);
    }

    if (
      mentionedInCandidate &&
      !isOfficialCardAllowedByApprovedList(
        officialCard,
        params.req.approvedCardsList
      )
    ) {
      return {
        valid: false,
        cleanedText: baseValidation.cleanedText,
        rejectedReason: `النص يذكر بطاقة رسمية غير معتمدة في هذه الخطوة: (${officialCard.rawLabel}).`,
      };
    }
  }

  // Complementary guard: UNAPPROVED_OBJECT_GUARD_LIST for common out-of-curriculum objects
  const approvedCorpusNormalized = normalizeArabicForCardMatching(
    [
      params.req.originalPrompt,
      params.req.objectiveTitle,
      ...params.req.approvedCardsList,
    ].join(' ')
  );

  for (const unapprovedWord of UNAPPROVED_OBJECT_GUARD_LIST) {
    const unapprovedMatch = normalizeArabicForCardMatching(unapprovedWord);
    if (
      candidateTokenForms.has(unapprovedMatch) &&
      !approvedCorpusNormalized.includes(unapprovedMatch)
    ) {
      return {
        valid: false,
        cleanedText: baseValidation.cleanedText,
        rejectedReason: `النص أدخل عنصراً غير معتمد خارج بطاقات الخطوة: (${unapprovedWord}).`,
      };
    }
  }

  return {
    valid: true,
    cleanedText: baseValidation.cleanedText,
  };
}

/**
 * Selects a strategy-aligned fallback prompt from the curriculum fallback dictionary
 * ONLY if it passes all verification checks (`verifyConstrainedCandidateOutput` + `validateOutput`).
 * Otherwise falls back safely to `originalPrompt` ONLY IF `validateOutput(originalPrompt).valid` is true,
 * and NEVER returns an unvalidated text under `source: 'fallback_safe'`.
 */
export function selectStrategyAlignedFallbackPrompt(
  req: ConstrainedSimplifyRequest
): ConstrainedSimplifyResponse {
  const strategyToFallbackIndex: Record<LinguisticStrategyId, number> = {
    core_reduction: 0,
    rhythmic_cloze: 1,
    linguistic_modeling: 3,
    binary_choice_phrasing: 4,
  };

  let stepOptions =
    FALLBACK_PROMPTS[req.activityId]?.[req.stepId]?.[req.languageLevel] || [];

  if (req.activityId === 'classroom_participation' && req.stepId === 1) {
    if (req.variation === 'ألوان') {
      stepOptions =
        CLASSROOM_PARTICIPATION_COLORS_STEP1_FALLBACKS[req.languageLevel] || [];
    } else if (req.variation === 'حيوانات مألوفة') {
      stepOptions =
        CLASSROOM_PARTICIPATION_ANIMALS_STEP1_FALLBACKS[req.languageLevel] || [];
    }
  }

  const preferredIndex = strategyToFallbackIndex[req.linguisticStrategy];
  const candidateFromDict = stepOptions[preferredIndex];

  if (candidateFromDict) {
    const verification = verifyConstrainedCandidateOutput({
      candidateText: candidateFromDict,
      req,
    });
    if (verification.valid) {
      return {
        simplifiedPrompt: verification.cleanedText,
        linguisticChangeNote:
          STRATEGY_DIRECTIVES[req.linguisticStrategy].defaultTechnicalNoteAr,
        source: 'fallback_safe',
      };
    }
  }

  // Only return originalPrompt if it passes validateOutput
  const validatedOriginal = validateOutput(req.originalPrompt);
  if (validatedOriginal.valid) {
    return {
      simplifiedPrompt: validatedOriginal.cleanedText,
      linguisticChangeNote:
        'تم الاحتفاظ بالتعليمة الأصلية المعتمدة (مسار الأمان الاحتياطي).',
      source: 'fallback_safe',
    };
  }

  // Last-resort strictly validated safe fallback (never returns unvalidated text)
  const firstApproved = req.targetCardLabel || req.approvedCardsList[0] || '';
  const cardBoundPrompt = firstApproved
    ? `اِخْتَرْ بِطَاقَةَ ${firstApproved}.`
    : 'انْظُرْ إِلَى البِطَاقَةْ.';
  const cardBoundValidation = validateOutput(cardBoundPrompt);
  const guaranteedSafeText = cardBoundValidation.valid
    ? cardBoundValidation.cleanedText
    : 'انْظُرْ إِلَى البِطَاقَةْ.';

  return {
    simplifiedPrompt: guaranteedSafeText,
    linguisticChangeNote:
      'تم تفعيل الصياغة الآمنة المختصرة بعد التحقق التربوي.',
    source: 'fallback_safe',
  };
}

export const PRIMARY_SIMPLIFY_MODEL = 'gemini-3.8-flash';

function buildConstrainedUserTaskPrompt(req: ConstrainedSimplifyRequest): string {
  const strategyInfo = STRATEGY_DIRECTIVES[req.linguisticStrategy];
  const allPrevious = Array.from(
    new Set([req.originalPrompt, ...(req.previousPrompts || [])].filter(Boolean))
  );
  const forbiddenPreviousList = allPrevious
    .map((p, idx) => `${idx + 1}. "${p}"`)
    .join('\n');

  const visualModeNote =
    req.communicationMode === 'بصري / بطاقات'
      ? 'تنبيه إلزامي: الطفل يستخدم التواصل البصري / البطاقات (PECS). لا تطلب منه النطق أو الكلام اللفظي، بل وجّه التعليمة لاختيار البطاقة أو الإشارة إليها.'
      : `نمط تواصل الطفل: ${req.communicationMode}.`;

  const targetCardLine = req.targetCardLabel
    ? `- البطاقة المستهدفة في هذه الخطوة: "${req.targetCardLabel}"`
    : `- البطاقات المعتمدة المتاحة: (${req.approvedCardsList.join('، ')})`;

  return `نفّذ صياغة لغوية مبسطة للتعليمة التالية وفق العقد المقيد:

1. الهدف التعليمي الثابت (يُمنع تغييره):
- معرف الهدف: ${req.objectiveId}
- عنوان الهدف: ${req.objectiveTitle}
- النشاط: ${req.activityId} (${req.variation} — الخطوة ${req.stepId})

2. استراتيجية الصياغة اللغوية المحددة من محرك التكيف (التزم بها حصراً):
- الاستراتيجية: ${strategyInfo.labelAr}
- التوجيه: ${strategyInfo.directiveAr}

3. خصائص الطفل والقيود اللغوية:
- المستوى اللغوي: ${LEVEL_DESCRIPTIONS[req.languageLevel]}
- ${visualModeNote}

4. البطاقات البصرية المعتمدة في الخطوة (يُمنع ذكر أي بطاقة أو عنصر خارجها):
- القائمة المعتمدة (approvedCardsList): [${req.approvedCardsList.map((c) => `"${c}"`).join(', ')}]
${targetCardLine}

5. التعليمة الأصلية والجمل السابقة الممنوع تكرارها:
${forbiddenPreviousList}

أرجع كائن JSON صالح فقط (بدون أي نص خارج JSON وبدون أي تفسير علمي أو سريري) بالحقلين التاليين فقط:
{
  "simplifiedPrompt": "الجملة المبسطة المشكولة مع تسكين أواخر الكلمات (ْ)، جملة أو جملتان كحد أقصى وبما لا يتجاوز 15 كلمة",
  "linguisticChangeNote": "وصف تقني مختصر في سطر واحد يوضح التعديل اللغوي المنفذ (مثل: اختصار التعليمة إلى فعل مباشر واسم البطاقة)"
}`;
}

function parseAndVerifyConstrainedJsonOutput(
  rawText: string,
  req: ConstrainedSimplifyRequest,
  meta: { provider: AIProviderId; model: string }
): ConstrainedSimplifyResponse {
  const strategyInfo = STRATEGY_DIRECTIVES[req.linguisticStrategy];
  const fallbackWithMeta = (
    fallbackReason: 'provider_error'
  ): ConstrainedSimplifyResponse => ({
    ...selectStrategyAlignedFallbackPrompt(req),
    provider: meta.provider,
    model: meta.model,
    fallbackReason,
  });

  const trimmed = rawText.trim();
  if (!trimmed) {
    return fallbackWithMeta('provider_error');
  }

  const jsonMatch = trimmed.match(/\{[\s\S]*\}/);
  if (!jsonMatch) {
    return fallbackWithMeta('provider_error');
  }

  let parsedObj: Record<string, unknown>;
  try {
    parsedObj = JSON.parse(jsonMatch[0]) as Record<string, unknown>;
  } catch {
    return fallbackWithMeta('provider_error');
  }

  const parsedPrompt =
    typeof parsedObj.simplifiedPrompt === 'string'
      ? parsedObj.simplifiedPrompt.trim()
      : '';
  if (!parsedPrompt) {
    return fallbackWithMeta('provider_error');
  }

  const parsedNote =
    typeof parsedObj.linguisticChangeNote === 'string' &&
    parsedObj.linguisticChangeNote.trim().length > 0
      ? parsedObj.linguisticChangeNote.trim()
      : strategyInfo.defaultTechnicalNoteAr;

  const verification = verifyConstrainedCandidateOutput({
    candidateText: parsedPrompt,
    req,
  });

  if (verification.valid) {
    return {
      simplifiedPrompt: verification.cleanedText,
      linguisticChangeNote: parsedNote,
      source: 'gemini_generated_rule_checked',
      provider: meta.provider,
      model: meta.model,
    };
  }

  return fallbackWithMeta('provider_error');
}

async function generateWithClaude(
  req: ConstrainedSimplifyRequest
): Promise<ConstrainedSimplifyResponse> {
  const resolvedModel =
    req.model && (ALLOWED_CLAUDE_MODELS as readonly string[]).includes(req.model)
      ? req.model
      : DEFAULT_CLAUDE_MODEL;

  const client = getAnthropicClient();
  if (!client) {
    return {
      ...selectStrategyAlignedFallbackPrompt(req),
      provider: 'anthropic',
      model: resolvedModel,
      fallbackReason: 'missing_anthropic_key',
      message: MISSING_ANTHROPIC_KEY_MESSAGE_AR,
    };
  }

  const userTaskPrompt = buildConstrainedUserTaskPrompt(req);

  try {
    // Note: @anthropic-ai/sdk v1.25.0 omits `temperature` on Claude 5.x Messages API params;
    // system instruction goes in `system`, task in `messages`, max_tokens=256, maxRetries=0.
    const response = await client.messages.create({
      model: resolvedModel,
      max_tokens: CLAUDE_MAX_TOKENS,
      system: CONSTRAINED_FORMULATION_SYSTEM_INSTRUCTION,
      messages: [{ role: 'user', content: userTaskPrompt }],
    });

    const rawText = Array.isArray(response.content)
      ? response.content
          .filter((block) => block.type === 'text' && typeof block.text === 'string')
          .map((block) => block.text as string)
          .join('')
      : '';

    return parseAndVerifyConstrainedJsonOutput(rawText, req, {
      provider: 'anthropic',
      model: resolvedModel,
    });
  } catch {
    // Strict isolation: NEVER fall back from Claude to Gemini
    return {
      ...selectStrategyAlignedFallbackPrompt(req),
      provider: 'anthropic',
      model: resolvedModel,
      fallbackReason: 'provider_error',
    };
  }
}

async function generateWithGemini(
  req: ConstrainedSimplifyRequest
): Promise<ConstrainedSimplifyResponse> {
  const resolvedModel = PRIMARY_SIMPLIFY_MODEL;
  const ai = getGenAIClient();
  if (!ai) {
    return {
      ...selectStrategyAlignedFallbackPrompt(req),
      provider: 'gemini',
      model: resolvedModel,
      fallbackReason: 'provider_error',
    };
  }

  const userTaskPrompt = buildConstrainedUserTaskPrompt(req);

  try {
    const response = await ai.models.generateContent({
      model: resolvedModel,
      contents: userTaskPrompt,
      config: {
        systemInstruction: CONSTRAINED_FORMULATION_SYSTEM_INSTRUCTION,
        temperature: 0.4,
        thinkingConfig: {
          thinkingLevel: ThinkingLevel.LOW,
        },
      },
    });

    return parseAndVerifyConstrainedJsonOutput(response.text || '', req, {
      provider: 'gemini',
      model: resolvedModel,
    });
  } catch {
    return {
      ...selectStrategyAlignedFallbackPrompt(req),
      provider: 'gemini',
      model: resolvedModel,
      fallbackReason: 'provider_error',
    };
  }
}

/**
 * Executes the v2.2 Constrained Linguistic Formulation via the explicitly selected provider
 * (`anthropic` default or `gemini`).
 * - Both providers share the exact same system instruction, task prompt, safety filter, and output verifier.
 * - Each request calls the selected provider strictly ONCE (no retries, no cross-provider fallback).
 * - Falls back directly to `selectStrategyAlignedFallbackPrompt(req)` on missing key, error, or rejected output.
 */
export async function generateRuleCheckedSimplifiedPrompt(
  req: ConstrainedSimplifyRequest
): Promise<ConstrainedSimplifyResponse> {
  if (req.provider === 'gemini') {
    return generateWithGemini(req);
  }
  return generateWithClaude(req);
}

// ==================== LEGACY ADAPTER (FOR UN-UPDATED App.tsx PRIOR TO PHASE 3) ====================

const LEGACY_MECHANIC_INSTRUCTIONS: Array<{ title: string; directive: string }> = [
  {
    title: INTERACTION_MECHANICS_LABELS[0],
    directive:
      'الآلية 1 — الاختزال المحوري البصري (Core PECS Reduction): قلّصي الجملة إلى كلمتين محوريتين بديلتين ومباشرتين (مثل: "أَهْلاً يَا صَدِيقِي."، "مَرْحَباً بِكُمْ.") مرتبطتين ببطاقة PECS، مع تسكين آخر الجملة.',
  },
  {
    title: INTERACTION_MECHANICS_LABELS[1],
    directive:
      'الآلية 2 — الإغلاق الصوتي الإيقاعي (Rhythmic Cloze): صوغي عبارة تشويقية تترك الكلمة الأخيرة ليكملها الطفل أو يشير لبطاقتها (مثل: "نَقُولُ صَبَاحُ الـ... خَيْرْ!").',
  },
  {
    title: INTERACTION_MECHANICS_LABELS[2],
    directive:
      'الآلية 3 — النمذجة الحركية والحسية (Motor/Sensory Modeling): اربطي الكلمة بفعل بصري لطيف يطابق بطاقة PECS (مثل: "نُلَوِّحُ بِاليَدِ، مَرْحَباً!").',
  },
  {
    title: INTERACTION_MECHANICS_LABELS[3],
    directive:
      'الآلية 4 — النمذجة بضمير المتكلم (First-Person Gestalt): صوغي العبارة على لسان الطفل بضمير المتكلم ("أَنَا...") لتسهيل التقليد اللغوي لمن لديه مصاداة (Echolalia).',
  },
  {
    title: INTERACTION_MECHANICS_LABELS[4],
    directive:
      'الآلية 5 — التخيير البصري المباشر (Forced Alternatives): حوّلي التعليمة إلى دعوة اختيار بسيطة وواضحة بين البطاقات المعروضة باستخدام "أَمْ".',
  },
];

async function generateLegacyConstrainedArabicPrompt(params: {
  activity_id: ActivityId;
  step_id: number;
  language_level: LanguageLevel;
  support_type: 'simplify' | 'variation';
  current_prompt: string;
  approved_cards_list: string[];
  previousPrompts: string[];
  attemptIndex: number;
}): Promise<{
  text: string;
  simplified_text: string;
  simplifiedPrompt: string;
  scientific_rationale: string;
  scientificRationale: string;
  mechanic_used: string;
  source: 'gemini_verified' | 'fallback_safe';
  model_status: 'gemini_verified' | 'fallback_used' | 'rejected_by_filter';
  raw_output?: string;
  validation_reason?: string;
}> {
  const allPrevious = Array.from(
    new Set([params.current_prompt, ...(params.previousPrompts || [])].filter(Boolean))
  );
  const normalizedPrevSet = new Set(allPrevious.map((p) => stripArabicDiacritics(p)));

  const variedFallback = getVariedFallbackPrompt(
    params.activity_id,
    params.step_id,
    params.language_level,
    allPrevious
  );

  const mechanicIdx = Math.abs(params.attemptIndex) % LEGACY_MECHANIC_INSTRUCTIONS.length;
  const selectedMechanic = LEGACY_MECHANIC_INSTRUCTIONS[mechanicIdx];

  const ai = getGenAIClient();
  if (!ai) {
    return {
      text: variedFallback.simplifiedPrompt,
      simplified_text: variedFallback.simplifiedPrompt,
      simplifiedPrompt: variedFallback.simplifiedPrompt,
      scientific_rationale: variedFallback.scientificRationale,
      scientificRationale: variedFallback.scientificRationale,
      mechanic_used: variedFallback.mechanicName,
      source: 'fallback_safe',
      model_status: 'fallback_used',
      validation_reason: 'تم استخدام التنويع الاحتياطي المعتمد (عدم توفر مفتاح الخادم).',
    };
  }

  const forbiddenPreviousList = allPrevious.map((p, idx) => `${idx + 1}. "${p}"`).join('\n');

  const userTaskPrompt = `المطلوب الآن تطبيق المرجع العلمي في <system_architecture> و <knowledge_base> لتوليد جملة مبسطة جديدة وتفسير علمي مخصص:

1. الآلية المختارة إجبارياً لهذه الضغطة من <interaction_mechanics_bank>:
- ${selectedMechanic.directive}

2. الجمل السابقة الممنوع تكرارها نهائياً في هذه الخطوة (previousPrompts):
${forbiddenPreviousList}

3. سياق الموقف التعليمي:
- النشاط: ${params.activity_id} (الخطوة رقم ${params.step_id})
- المستوى اللغوي للطفل: ${LEVEL_DESCRIPTIONS[params.language_level]}
- البطاقات البصرية المعروضة على الشاشة (PECS Cards): (${params.approved_cards_list.join('، ')})

أرجعي كائن JSON صالح فقط (بدون أي نص خارج JSON) يحتوي على الحقلين التاليين:
{
  "simplifiedPrompt": "الجملة الجديدة المشكولة تشكيلاً كاملاً مع تسكين أواخر الكلمات (ْ) وغير المكررة، وأقل من 15 كلمة",
  "scientificRationale": "تفسير علمي تربوي مخصص يشرح للمعلم بدقة كيف تم تكييف هذه الجملة الجديدة وفق منهج TEACCH و PECS وباستخدام (${selectedMechanic.title}) ولماذا تناسب المستوى اللغوي (${params.language_level}) للطفل."
}`;

  const modelsToTry = [
    'gemini-3.8-flash',
    'gemini-flash-latest',
    'gemini-3.1-flash-lite-preview',
  ];

  let lastErrorMsg = '';

  for (const modelName of modelsToTry) {
    try {
      let response;
      try {
        response = await ai.models.generateContent({
          model: modelName,
          contents: userTaskPrompt,
          config: {
            systemInstruction: ASMAE_SYSTEM_INSTRUCTION,
            temperature: 0.85,
          },
        });
      } catch (innerErr: unknown) {
        const msg = innerErr instanceof Error ? innerErr.message : String(innerErr);
        if (msg.includes('Developer instruction') || msg.includes('systemInstruction')) {
          response = await ai.models.generateContent({
            model: modelName,
            contents: `${ASMAE_SYSTEM_INSTRUCTION}\n\n${userTaskPrompt}`,
            config: {
              temperature: 0.85,
            },
          });
        } else {
          throw innerErr;
        }
      }

      const rawText = (response.text || '').trim();
      if (!rawText) continue;

      let parsedPrompt = '';
      let parsedRationale = '';

      const jsonMatch = rawText.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        try {
          const parsedObj = JSON.parse(jsonMatch[0]);
          parsedPrompt = String(
            parsedObj.simplifiedPrompt || parsedObj.simplified_text || parsedObj.text || ''
          ).trim();
          parsedRationale = String(
            parsedObj.scientificRationale || parsedObj.scientific_rationale || ''
          ).trim();
        } catch {
          const promptMatch = rawText.match(
            /"(?:simplifiedPrompt|simplified_text)"\s*:\s*"([^"]+)"/
          );
          const rationaleMatch = rawText.match(
            /"(?:scientificRationale|scientific_rationale)"\s*:\s*"([^"]+)"/
          );
          if (promptMatch?.[1]) parsedPrompt = promptMatch[1].trim();
          if (rationaleMatch?.[1]) parsedRationale = rationaleMatch[1].trim();
        }
      }

      if (!parsedPrompt) {
        continue;
      }

      const validation = validateOutput(parsedPrompt);
      const isDuplicate = normalizedPrevSet.has(
        stripArabicDiacritics(validation.cleanedText)
      );

      if (validation.valid && !isDuplicate) {
        const finalRationale =
          parsedRationale ||
          `تم تطبيق (${selectedMechanic.title}) وفق منهجي TEACCH و PECS لتكييف الجملة ديناميكياً مع المستوى اللغوي (${params.language_level}) للطفل مع تقليص الحمل المعرفي السمعي وتسكين الوقف.`;

        return {
          text: validation.cleanedText,
          simplified_text: validation.cleanedText,
          simplifiedPrompt: validation.cleanedText,
          scientific_rationale: finalRationale,
          scientificRationale: finalRationale,
          mechanic_used: selectedMechanic.title,
          source: 'gemini_verified',
          model_status: 'gemini_verified',
          raw_output: rawText,
        };
      } else if (!validation.valid) {
        lastErrorMsg = validation.rejectedReason || 'تم رفض النص بواسطة فلتر الأمان.';
      } else {
        lastErrorMsg = 'قام النموذج بتوليد جملة مكررة، جاري اختيار صياغة بديلة غير مكررة.';
      }
    } catch (err: unknown) {
      lastErrorMsg = err instanceof Error ? err.message : String(err);
      continue;
    }
  }

  return {
    text: variedFallback.simplifiedPrompt,
    simplified_text: variedFallback.simplifiedPrompt,
    simplifiedPrompt: variedFallback.simplifiedPrompt,
    scientific_rationale: variedFallback.scientificRationale,
    scientificRationale: variedFallback.scientificRationale,
    mechanic_used: variedFallback.mechanicName,
    source: 'fallback_safe',
    model_status: 'fallback_used',
    validation_reason: lastErrorMsg
      ? `تم تفعيل التنويع التكيفي المعتمد للمستوى ${params.language_level}.`
      : 'تم تفعيل التنويع التكيفي الآمن تلقائياً.',
  };
}

// ==================== API ROUTES ====================

export function getAIProvidersAvailability(): {
  geminiConfigured: boolean;
  claudeConfigured: boolean;
} {
  return {
    geminiConfigured: getGenAIClient() !== null,
    claudeConfigured: getAnthropicClient() !== null,
  };
}

app.get('/api/ai-providers/status', (_req, res) => {
  res.json(getAIProvidersAvailability());
});

app.post('/api/gemini/simplify', async (req, res) => {
  const body = (req.body || {}) as Record<string, unknown>;

  // 1. V2.2 Constrained Formulation Contract Path
  if (isV2ConstrainedContractBody(body)) {
    const contractCheck = validateConstrainedSimplifyRequest(body);
    if (!contractCheck.valid || !contractCheck.normalizedRequest) {
      res.status(contractCheck.statusCode).json({
        error: contractCheck.errorCode || 'INVALID_REQUEST_CONTRACT',
        message:
          contractCheck.errorMessage ||
          'عقد الطلب غير صالح؛ لم يتم استدعاء Gemini.',
      });
      return;
    }

    try {
      const result = await generateRuleCheckedSimplifiedPrompt(
        contractCheck.normalizedRequest
      );
      res.json(result);
      return;
    } catch {
      const fallbackResult = selectStrategyAlignedFallbackPrompt(
        contractCheck.normalizedRequest
      );
      res.json(fallbackResult);
      return;
    }
  }

  // 2. Temporary Legacy Adapter Path (supports un-updated App.tsx snake_case requests prior to Phase 3)
  try {
    const {
      activity_id = 'greeting',
      step_id = 1,
      language_level = 1,
      support_type = 'simplify',
      current_prompt = 'صَبَاحُ الخَيْرِ، يَا أَصْدِقَاءْ.',
      approved_cards_list = [],
      previousPrompts = [],
      attemptIndex = 0,
    } = body;

    const result = await generateLegacyConstrainedArabicPrompt({
      activity_id: (ALLOWED_ACTIVITY_IDS.includes(activity_id as ActivityId)
        ? activity_id
        : 'greeting') as ActivityId,
      step_id: Number(step_id) || 1,
      language_level: ([1, 2, 3].includes(Number(language_level))
        ? Number(language_level)
        : 1) as LanguageLevel,
      support_type: support_type === 'variation' ? 'variation' : 'simplify',
      current_prompt: String(current_prompt || 'صَبَاحُ الخَيْرِ، يَا أَصْدِقَاءْ.'),
      approved_cards_list: Array.isArray(approved_cards_list)
        ? approved_cards_list.map(String)
        : [],
      previousPrompts: Array.isArray(previousPrompts)
        ? previousPrompts.map(String)
        : [],
      attemptIndex: Number(attemptIndex) || 0,
    });

    res.json(result);
  } catch (error) {
    const varied = getVariedFallbackPrompt('greeting', 1, 1, []);
    res.json({
      text: varied.simplifiedPrompt,
      simplified_text: varied.simplifiedPrompt,
      simplifiedPrompt: varied.simplifiedPrompt,
      scientific_rationale: varied.scientificRationale,
      scientificRationale: varied.scientificRationale,
      mechanic_used: varied.mechanicName,
      source: 'fallback_safe',
      model_status: 'fallback_used',
      validation_reason:
        error instanceof Error
          ? error.message
          : 'خطأ غير متوقع، تم استخدام التنويع الاحتياطي.',
    });
  }
});

app.post('/api/gemini/test-safety', async (req, res) => {
  const { sampleText } = req.body || {};
  const validation = validateOutput(String(sampleText || ''));
  res.json(validation);
});

async function startServer() {
  if (process.env.NODE_ENV === 'production') {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
    app.listen(PORT, '0.0.0.0', () => {
      console.log(`ASMAE EDU-INCLUSION Server running on http://0.0.0.0:${PORT}`);
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vitePromise = createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });

    app.use(async (req, res, next) => {
      try {
        const vite = await vitePromise;
        vite.middlewares(req, res, next);
      } catch (err) {
        next(err);
      }
    });

    // Bind port 3000 immediately so health checks succeed without delay
    app.listen(PORT, '0.0.0.0', () => {
      console.log(`ASMAE EDU-INCLUSION Server running on http://0.0.0.0:${PORT}`);
    });
  }
}

const isTestRunnerEntry =
  process.env.ASMAE_SKIP_SERVER_LISTEN === '1' ||
  (typeof process.argv[1] === 'string' && /\.test\.[jt]s$/i.test(process.argv[1]));

if (!isTestRunnerEntry) {
  startServer();
}

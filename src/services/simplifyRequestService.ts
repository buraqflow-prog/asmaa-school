import {
  ActivityId,
  AdaptivePolicyConfig,
  ChildProfile,
  LanguageLevel,
  LinguisticStrategyId,
  PromptSource,
  StepDefinition,
  SystemEventRecord,
} from '../types';
import {
  stripArabicDiacritics,
  validateOutput,
} from '../data/curriculum';

export const OFFICIAL_COMMUNICATION_MODES: readonly ChildProfile['communication_mode'][] = [
  'لفظي',
  'بصري / بطاقات',
  'إشارة + لفظي محدود',
  'متنوع',
] as const;

/**
 * Preserves the exact diversification cycle order originally indexed by `simplifyAttemptIndex`
 * (matching `INTERACTION_MECHANICS_LABELS`), mapped deterministically to the 4 approved V2.2
 * `LinguisticStrategyId` values outside Gemini.
 */
export const ATTEMPT_INDEX_TO_V2_STRATEGY: readonly LinguisticStrategyId[] = [
  'core_reduction',         // 0: Core PECS Reduction
  'rhythmic_cloze',         // 1: Rhythmic Cloze
  'linguistic_modeling',    // 2: Motor/Sensory Modeling
  'linguistic_modeling',    // 3: First-Person Gestalt Modeling
  'binary_choice_phrasing', // 4: Forced Alternatives
] as const;

export const V2_STRATEGY_LABELS_AR: Record<LinguisticStrategyId, string> = {
  core_reduction: 'اختصار التعليمة المحورية (core_reduction)',
  rhythmic_cloze: 'الإكمال اللفظي الإيقاعي الموجه (rhythmic_cloze)',
  linguistic_modeling: 'النمذجة اللغوية المباشرة (linguistic_modeling)',
  binary_choice_phrasing: 'صياغة التخيير الثنائي المباشر (binary_choice_phrasing)',
};

export type AIProviderId = 'anthropic' | 'gemini';

export const DEFAULT_AI_PROVIDER: AIProviderId = 'anthropic';
export const DEFAULT_GEMINI_MODEL = 'gemini-3.8-flash';
export const DEFAULT_CLAUDE_MODEL = 'claude-sonnet-5-6';

export const ALLOWED_GEMINI_MODELS = [DEFAULT_GEMINI_MODEL] as const;
export const ALLOWED_CLAUDE_MODELS = [
  'claude-haiku-5-5',
  'claude-sonnet-5-6',
] as const;

export const CLAUDE_MODEL_OPTIONS: ReadonlyArray<{
  id: (typeof ALLOWED_CLAUDE_MODELS)[number];
  name: string;
  description: string;
}> = [
  {
    id: 'claude-sonnet-5-6',
    name: 'Claude Sonnet 5.6',
    description: 'النموذج الافتراضي للتبسيط اللغوي — قدرة لغوية أعلى لصياغات تعليمية دقيقة ومضبوطة',
  },
  {
    id: 'claude-haiku-5-5',
    name: 'Claude Haiku 5.5',
    description: 'خيار بديل سريع وخفيف للتفاعل اللحظي',
  },
] as const;

export const AI_PROVIDER_STORAGE_KEYS = {
  provider: 'ASMAE_AI_PROVIDER',
  model: 'ASMAE_AI_MODEL',
  migratedToAnthropicDefaultV1: 'ASMAE_AI_DEFAULT_ANTHROPIC_MIGRATED_V1',
  migratedToSonnetDefaultV2: 'ASMAE_AI_DEFAULT_SONNET_MIGRATED_V2',
} as const;

export interface AIProviderConfig {
  provider: AIProviderId;
  model: string;
}

export function normalizeAIProviderConfig(input?: {
  provider?: unknown;
  model?: unknown;
}): AIProviderConfig {
  const rawProvider = input?.provider;
  const rawModel = typeof input?.model === 'string' ? input.model.trim() : '';

  if (rawProvider === 'gemini') {
    return {
      provider: 'gemini',
      model: DEFAULT_GEMINI_MODEL,
    };
  }

  // Only preserve a saved Claude model when the provider is explicitly Anthropic (or legacy `'claude'`)
  if (rawProvider === 'anthropic' || rawProvider === 'claude') {
    const validClaudeModel = (ALLOWED_CLAUDE_MODELS as readonly string[]).includes(rawModel)
      ? rawModel
      : DEFAULT_CLAUDE_MODEL;
    return {
      provider: DEFAULT_AI_PROVIDER,
      model: validClaudeModel,
    };
  }

  return {
    provider: DEFAULT_AI_PROVIDER,
    model: DEFAULT_CLAUDE_MODEL,
  };
}

export function getSavedAIProviderConfig(): AIProviderConfig {
  if (typeof window === 'undefined' || !window.localStorage) {
    return {
      provider: DEFAULT_AI_PROVIDER,
      model: DEFAULT_CLAUDE_MODEL,
    };
  }
  try {
    const savedProvider = window.localStorage.getItem(AI_PROVIDER_STORAGE_KEYS.provider);
    const savedModel = window.localStorage.getItem(AI_PROVIDER_STORAGE_KEYS.model);
    const migratedV1 = window.localStorage.getItem(
      AI_PROVIDER_STORAGE_KEYS.migratedToAnthropicDefaultV1
    );
    const migratedV2 = window.localStorage.getItem(
      AI_PROVIDER_STORAGE_KEYS.migratedToSonnetDefaultV2
    );

    // One-time migration to Claude Sonnet 5.6 as the default model:
    // - Fresh install or pre-v1 old Gemini default -> anthropic / claude-sonnet-5-6
    // - Prior v1 default (anthropic / claude-haiku-5-5) -> anthropic / claude-sonnet-5-6
    // - Explicit manual Gemini choice made AFTER v1 migration -> preserved
    if (migratedV2 !== '1') {
      const keepManualGemini =
        migratedV1 === '1' && savedProvider === 'gemini';
      const migratedConfig: AIProviderConfig = keepManualGemini
        ? { provider: 'gemini', model: DEFAULT_GEMINI_MODEL }
        : { provider: DEFAULT_AI_PROVIDER, model: DEFAULT_CLAUDE_MODEL };

      window.localStorage.setItem(
        AI_PROVIDER_STORAGE_KEYS.provider,
        migratedConfig.provider
      );
      window.localStorage.setItem(
        AI_PROVIDER_STORAGE_KEYS.model,
        migratedConfig.model
      );
      window.localStorage.setItem(
        AI_PROVIDER_STORAGE_KEYS.migratedToAnthropicDefaultV1,
        '1'
      );
      window.localStorage.setItem(
        AI_PROVIDER_STORAGE_KEYS.migratedToSonnetDefaultV2,
        '1'
      );
      return migratedConfig;
    }

    // After migration, strictly honor the user's saved manual selection.
    return normalizeAIProviderConfig({
      provider: savedProvider,
      model: savedModel,
    });
  } catch {
    return {
      provider: DEFAULT_AI_PROVIDER,
      model: DEFAULT_CLAUDE_MODEL,
    };
  }
}

export function saveAIProviderConfig(config: AIProviderConfig): AIProviderConfig {
  const normalized = normalizeAIProviderConfig(config);
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(AI_PROVIDER_STORAGE_KEYS.provider, normalized.provider);
      window.localStorage.setItem(AI_PROVIDER_STORAGE_KEYS.model, normalized.model);
      window.localStorage.setItem(
        AI_PROVIDER_STORAGE_KEYS.migratedToAnthropicDefaultV1,
        '1'
      );
      window.localStorage.setItem(
        AI_PROVIDER_STORAGE_KEYS.migratedToSonnetDefaultV2,
        '1'
      );
    } catch {
      // Ignore storage quota / access errors
    }
  }
  return normalized;
}

export function getAIProviderDisplayLabel(
  provider: AIProviderId,
  model?: string
): string {
  if (provider === 'anthropic') {
    const resolvedModel = model || DEFAULT_CLAUDE_MODEL;
    return `Anthropic Claude (${resolvedModel})`;
  }
  return `Google Gemini (${model || DEFAULT_GEMINI_MODEL})`;
}

export interface AIProviderAvailability {
  geminiConfigured: boolean;
  claudeConfigured: boolean;
}

export const CLAUDE_KEY_MISSING_SELECTION_ALERT_AR =
  'لا يمكن استخدام Anthropic Claude حالياً لأن مفتاح ANTHROPIC_API_KEY غير مضبوط في إعدادات أسرار الخادم. سيتم استخدام الصياغة الاحتياطية المحلية الآمنة دون الانتقال إلى Gemini.';

export function getAIModelShortLabel(config: AIProviderConfig): string {
  if (config.provider === 'anthropic') {
    return config.model === 'claude-sonnet-5-6' ? 'Claude Sonnet' : 'Claude Haiku';
  }
  return 'Gemini Flash';
}

export function canSelectAIProviderOption(
  provider: AIProviderId,
  availability: AIProviderAvailability | null
): boolean {
  if (provider === 'anthropic') {
    return availability?.claudeConfigured === true;
  }
  return true;
}

export function selectAIProviderConfigWithAvailability(
  target: AIProviderConfig,
  availability: AIProviderAvailability | null
):
  | { ok: true; config: AIProviderConfig }
  | { ok: false; error: string } {
  const normalized = normalizeAIProviderConfig(target);
  if (!canSelectAIProviderOption(normalized.provider, availability)) {
    return {
      ok: false,
      error: CLAUDE_KEY_MISSING_SELECTION_ALERT_AR,
    };
  }
  return {
    ok: true,
    config: saveAIProviderConfig(normalized),
  };
}

export interface V2SimplifyRequestPayload {
  provider: AIProviderId;
  model: string;
  activityId: ActivityId;
  variation: string;
  stepId: number;
  objectiveId: string;
  objectiveTitle: string;
  originalPrompt: string;
  languageLevel: LanguageLevel;
  communicationMode: ChildProfile['communication_mode'];
  linguisticStrategy: LinguisticStrategyId;
  approvedCardsList: string[];
  previousPrompts: string[];
  policyConfig: {
    allowRhythmicClozeForNonVerbal: boolean;
  };
}

export type BuildV2SimplifyPayloadResult =
  | {
      ready: true;
      payload: V2SimplifyRequestPayload;
      selectedStrategy: LinguisticStrategyId;
      strategyLabelAr: string;
    }
  | {
      ready: false;
      reason: 'missing_child' | 'invalid_communication_mode' | 'invalid_language_level' | 'missing_approved_cards';
    };

function normalizeCardLabelForUniqueness(text: string): string {
  return stripArabicDiacritics(String(text || ''))
    .replace(/[.!؟?,،:؛"'«»()[\]]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function hasValidChildForSimplify(
  child: ChildProfile | null | undefined
): child is ChildProfile {
  if (!child) return false;
  if (typeof child.child_id !== 'string' || child.child_id.trim().length === 0) {
    return false;
  }
  if (![1, 2, 3].includes(child.language_level)) {
    return false;
  }
  if (!OFFICIAL_COMMUNICATION_MODES.includes(child.communication_mode)) {
    return false;
  }
  return true;
}

export const INVALID_CHILD_FOR_SIMPLIFY_MESSAGE_AR =
  'يرجى اختيار ملف طفل صالح ومستوى لغوي معتمد (1 أو 2 أو 3) قبل تبسيط التعليمة.';

export type SimplifyChildGuardResult =
  | {
      allowed: true;
      languageLevel: LanguageLevel;
    }
  | {
      allowed: false;
      reason: 'missing_child' | 'invalid_language_level';
      messageAr: string;
    };

/**
 * Validates that a real child profile with an official `language_level` (1, 2, or 3)
 * exists before running either Gemini simplification or local fallback generation.
 * Never fabricates a default language level.
 */
export function validateChildLevelForSimplify(
  child: ChildProfile | null | undefined
): SimplifyChildGuardResult {
  if (
    !child ||
    typeof child.child_id !== 'string' ||
    child.child_id.trim().length === 0
  ) {
    return {
      allowed: false,
      reason: 'missing_child',
      messageAr: INVALID_CHILD_FOR_SIMPLIFY_MESSAGE_AR,
    };
  }

  if (
    child.language_level !== 1 &&
    child.language_level !== 2 &&
    child.language_level !== 3
  ) {
    return {
      allowed: false,
      reason: 'invalid_language_level',
      messageAr: INVALID_CHILD_FOR_SIMPLIFY_MESSAGE_AR,
    };
  }

  return {
    allowed: true,
    languageLevel: child.language_level,
  };
}

/**
 * Deterministically selects one of the 4 approved V2.2 linguistic strategies
 * purely outside Gemini:
 * 1. Follows the diversification cycle derived from `attemptIndex`.
 * 2. Respects the policy gate for `rhythmic_cloze` on `'بصري / بطاقات'`.
 * 3. Falls back from `binary_choice_phrasing` to `core_reduction` when fewer
 *    than 2 distinct approved cards are available.
 */
export function selectDeterministicV2Strategy(params: {
  attemptIndex: number;
  communicationMode: ChildProfile['communication_mode'];
  approvedCardsList: readonly string[];
  allowRhythmicClozeForNonVerbal: boolean;
}): LinguisticStrategyId {
  const safeIdx = Math.abs(Math.trunc(Number(params.attemptIndex) || 0));
  let candidate: LinguisticStrategyId =
    ATTEMPT_INDEX_TO_V2_STRATEGY[safeIdx % ATTEMPT_INDEX_TO_V2_STRATEGY.length];

  if (
    candidate === 'rhythmic_cloze' &&
    params.communicationMode === 'بصري / بطاقات' &&
    !params.allowRhythmicClozeForNonVerbal
  ) {
    candidate = 'linguistic_modeling';
  }

  if (candidate === 'binary_choice_phrasing') {
    const distinctCards = new Set(
      params.approvedCardsList
        .map((label) => normalizeCardLabelForUniqueness(label))
        .filter((label) => label.length > 0)
    );
    if (distinctCards.size < 2) {
      candidate = 'core_reduction';
    }
  }

  return candidate;
}

/**
 * Builds the strict V2.2 constrained simplify request payload from real session,
 * activity, step, child, and frozen session policy values.
 * Never invents fallback child data when `child` or `communication_mode` is missing/invalid.
 */
export function buildConstrainedSimplifyPayload(params: {
  activityId: ActivityId;
  variation: string;
  step: StepDefinition;
  originalPrompt: string;
  child: ChildProfile | null | undefined;
  attemptIndex: number;
  previousPrompts: readonly string[];
  activeSessionPolicy: Pick<AdaptivePolicyConfig, 'allowRhythmicClozeForNonVerbal'>;
  providerConfig?: AIProviderConfig;
}): BuildV2SimplifyPayloadResult {
  if (
    !params.child ||
    typeof params.child.child_id !== 'string' ||
    params.child.child_id.trim().length === 0
  ) {
    return { ready: false, reason: 'missing_child' };
  }

  if (!OFFICIAL_COMMUNICATION_MODES.includes(params.child.communication_mode)) {
    return { ready: false, reason: 'invalid_communication_mode' };
  }

  if (![1, 2, 3].includes(params.child.language_level)) {
    return { ready: false, reason: 'invalid_language_level' };
  }

  const approvedCardsList = params.step.cards
    .map((c) => c.label.trim())
    .filter((label) => label.length > 0);

  if (approvedCardsList.length === 0) {
    return { ready: false, reason: 'missing_approved_cards' };
  }

  const allowRhythmicClozeForNonVerbal =
    params.activeSessionPolicy.allowRhythmicClozeForNonVerbal === true;

  const linguisticStrategy = selectDeterministicV2Strategy({
    attemptIndex: params.attemptIndex,
    communicationMode: params.child.communication_mode,
    approvedCardsList,
    allowRhythmicClozeForNonVerbal,
  });

  const resolvedProvider = normalizeAIProviderConfig(
    params.providerConfig ?? getSavedAIProviderConfig()
  );

  const payload: V2SimplifyRequestPayload = {
    provider: resolvedProvider.provider,
    model: resolvedProvider.model,
    activityId: params.activityId,
    variation: params.variation,
    stepId: params.step.step_id,
    objectiveId: params.step.objective.objective_id,
    objectiveTitle: params.step.objective.objective_title,
    originalPrompt: params.originalPrompt,
    languageLevel: params.child.language_level,
    communicationMode: params.child.communication_mode,
    linguisticStrategy,
    approvedCardsList,
    previousPrompts: Array.from(
      new Set(
        params.previousPrompts
          .map((p) => p.trim())
          .filter((p) => p.length > 0)
      )
    ),
    policyConfig: {
      allowRhythmicClozeForNonVerbal,
    },
  };

  return {
    ready: true,
    payload,
    selectedStrategy: linguisticStrategy,
    strategyLabelAr: V2_STRATEGY_LABELS_AR[linguisticStrategy],
  };
}

/**
 * Validates and resolves a V2.2 simplify response on the client, preserving
 * local safety validation, anti-repetition against `historyToBlock`, and
 * proper mapping of `gemini_generated_rule_checked` vs `fallback_safe`.
 */
export function resolveV2SimplifyResponse(params: {
  data: {
    simplifiedPrompt?: unknown;
    linguisticChangeNote?: unknown;
    source?: unknown;
    provider?: unknown;
    model?: unknown;
    fallbackReason?: unknown;
    message?: unknown;
  };
  historyToBlock: readonly string[];
  fallbackPrompt: string;
  fallbackNote: string;
  fallbackLabel: string;
  selectedStrategyLabel: string;
}): {
  finalPrompt: string;
  finalNote: string;
  finalLabel: string;
  finalSource: PromptSource;
  finalStatus: SystemEventRecord['model_status'];
  usedLocalFallback: boolean;
  provider?: AIProviderId;
  model?: string;
  fallbackReason?: string;
  serverMessage?: string;
} {
  const provider: AIProviderId | undefined =
    params.data.provider === 'anthropic' || params.data.provider === 'claude'
      ? 'anthropic'
      : params.data.provider === 'gemini'
      ? 'gemini'
      : undefined;
  const model =
    typeof params.data.model === 'string' && params.data.model.trim().length > 0
      ? params.data.model.trim()
      : undefined;
  const fallbackReason =
    typeof params.data.fallbackReason === 'string' &&
    params.data.fallbackReason.trim().length > 0
      ? params.data.fallbackReason.trim()
      : undefined;
  const serverMessage =
    typeof params.data.message === 'string' && params.data.message.trim().length > 0
      ? params.data.message.trim()
      : undefined;

  const candidateText =
    typeof params.data.simplifiedPrompt === 'string'
      ? params.data.simplifiedPrompt.trim()
      : '';
  const candidateNote =
    typeof params.data.linguisticChangeNote === 'string' &&
    params.data.linguisticChangeNote.trim().length > 0
      ? params.data.linguisticChangeNote.trim()
      : params.fallbackNote;

  const clientValidation = validateOutput(candidateText);
  const normalizedCandidate = stripArabicDiacritics(candidateText);
  const isRepeatedOnClient =
    candidateText.length > 0 &&
    params.historyToBlock.some(
      (prev) => stripArabicDiacritics(prev) === normalizedCandidate
    );

  if (!clientValidation.valid || isRepeatedOnClient) {
    return {
      finalPrompt: params.fallbackPrompt,
      finalNote: params.fallbackNote,
      finalLabel: params.fallbackLabel,
      finalSource: 'fallback_safe',
      finalStatus: !clientValidation.valid ? 'rejected_by_filter' : 'fallback_used',
      usedLocalFallback: true,
      provider,
      model,
      fallbackReason,
      serverMessage,
    };
  }

  const isRuleCheckedGenerated =
    params.data.source === 'gemini_generated_rule_checked';

  return {
    finalPrompt: clientValidation.cleanedText,
    finalNote: candidateNote,
    finalLabel: params.selectedStrategyLabel,
    finalSource: isRuleCheckedGenerated
      ? 'gemini_generated_rule_checked'
      : 'fallback_safe',
    finalStatus: isRuleCheckedGenerated
      ? 'gemini_generated_rule_checked'
      : 'fallback_used',
    usedLocalFallback: false,
    provider,
    model,
    fallbackReason,
    serverMessage,
  };
}

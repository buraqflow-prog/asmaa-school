import { AdaptivePolicyConfig, LinguisticStrategyId } from '../types';
import {
  computePolicyVersion,
  DEFAULT_ADAPTIVE_POLICY,
} from './adaptiveEngine';

export type RepeatSpeechDefaultStrategy = Exclude<
  LinguisticStrategyId,
  'rhythmic_cloze'
>;

export const ALLOWED_REPEAT_SPEECH_STRATEGIES: readonly RepeatSpeechDefaultStrategy[] =
  ['core_reduction', 'linguistic_modeling', 'binary_choice_phrasing'];

export const REPEAT_SPEECH_STRATEGY_OPTIONS: ReadonlyArray<{
  value: RepeatSpeechDefaultStrategy;
  label: string;
}> = [
  {
    value: 'core_reduction',
    label: 'اختصار الجملة إلى النواة الدلالية (core_reduction)',
  },
  {
    value: 'linguistic_modeling',
    label: 'النمذجة اللغوية المباشرة (linguistic_modeling)',
  },
  {
    value: 'binary_choice_phrasing',
    label: 'صياغة التخيير الثنائي (binary_choice_phrasing)',
  },
];

export const MIN_NO_RESPONSE_ATTEMPTS = 1;
export const MAX_NO_RESPONSE_ATTEMPTS = 4;

export const MIN_SLOW_PLAYBACK_RATE = 0.7;
export const MAX_SLOW_PLAYBACK_RATE = 1.0;

export type AdaptivePolicyDraft = Omit<
  AdaptivePolicyConfig,
  'policy_version' | 'updated_at'
>;

export interface PolicyValidationResult {
  valid: boolean;
  errors: string[];
  sanitized?: AdaptivePolicyDraft;
}

const ALLOWED_REPEAT_STRATEGY_SET = new Set<string>(
  ALLOWED_REPEAT_SPEECH_STRATEGIES
);

/**
 * Returns an isolated copy of an `AdaptivePolicyConfig` snapshot so edits to global
 * settings never mutate a session's or trace's historical snapshot.
 */
export function clonePolicySnapshot(
  policy: AdaptivePolicyConfig
): AdaptivePolicyConfig {
  return { ...policy };
}

/**
 * Extracts editable draft fields from a full policy config.
 */
export function toPolicyDraft(
  policy: AdaptivePolicyConfig
): AdaptivePolicyDraft {
  return {
    autoMatchInitialPromptToLanguageLevel:
      policy.autoMatchInitialPromptToLanguageLevel,
    maxNoResponseAttemptsBeforeDelegate:
      policy.maxNoResponseAttemptsBeforeDelegate,
    enablePromptFadingAfterHumanHelp: policy.enablePromptFadingAfterHumanHelp,
    defaultLinguisticStrategyForRepeatSpeech:
      policy.defaultLinguisticStrategyForRepeatSpeech,
    allowRhythmicClozeForNonVerbal: policy.allowRhythmicClozeForNonVerbal,
    recommendTwoCardReductionOnVisualDistraction:
      policy.recommendTwoCardReductionOnVisualDistraction,
    recommendAudioSlowdownOnSoundSensitivity:
      policy.recommendAudioSlowdownOnSoundSensitivity,
    recommendedSlowPlaybackRate: Number(
      policy.recommendedSlowPlaybackRate.toFixed(2)
    ),
  };
}

/**
 * Builds `policy_version` and an immutable `policy_snapshot` copy for a new `SessionRecord`.
 */
export function buildSessionPolicyFields(
  policy: AdaptivePolicyConfig
): Pick<AdaptivePolicyConfig, 'policy_version'> & {
  policy_snapshot: AdaptivePolicyConfig;
} {
  const snapshot = clonePolicySnapshot({
    ...policy,
    policy_version: computePolicyVersion(policy),
  });
  return {
    policy_version: snapshot.policy_version,
    policy_snapshot: snapshot,
  };
}

/**
 * Strict validation for Adaptive Policy Settings before saving to local storage.
 * - Rejects `maxNoResponseAttemptsBeforeDelegate` outside integer range 1..4.
 * - Rejects any `defaultLinguisticStrategyForRepeatSpeech` not in the 3 approved
 *   strategies (explicitly disallows `rhythmic_cloze` here).
 * - Rejects `recommendedSlowPlaybackRate` outside 0.70..1.00.
 */
export function validateAdaptivePolicyInput(
  input: Partial<AdaptivePolicyDraft> & Record<string, unknown>
): PolicyValidationResult {
  const errors: string[] = [];

  const boolFields: Array<{
    key: keyof Pick<
      AdaptivePolicyDraft,
      | 'autoMatchInitialPromptToLanguageLevel'
      | 'enablePromptFadingAfterHumanHelp'
      | 'allowRhythmicClozeForNonVerbal'
      | 'recommendTwoCardReductionOnVisualDistraction'
      | 'recommendAudioSlowdownOnSoundSensitivity'
    >;
    label: string;
  }> = [
    {
      key: 'autoMatchInitialPromptToLanguageLevel',
      label: 'مطابقة التعليمة الافتتاحية للمستوى اللغوي',
    },
    {
      key: 'enablePromptFadingAfterHumanHelp',
      label: 'تخفيف المساعدة بعد تحقق الهدف بمساعدة بشرية',
    },
    {
      key: 'allowRhythmicClozeForNonVerbal',
      label: 'السماح باستراتيجية الإكمال اللفظي للنمط غير اللفظي',
    },
    {
      key: 'recommendTwoCardReductionOnVisualDistraction',
      label: 'تقليص البطاقات عند التشتت البصري',
    },
    {
      key: 'recommendAudioSlowdownOnSoundSensitivity',
      label: 'تخفيض سرعة الصوت عند الحساسية السمعية',
    },
  ];

  for (const field of boolFields) {
    if (typeof input[field.key] !== 'boolean') {
      errors.push(`حقل «${field.label}» يجب أن يكون قيمة منطقية (تشغيل/إيقاف).`);
    }
  }

  const maxAttemptsRaw = Number(input.maxNoResponseAttemptsBeforeDelegate);
  if (
    !Number.isFinite(maxAttemptsRaw) ||
    !Number.isInteger(maxAttemptsRaw) ||
    maxAttemptsRaw < MIN_NO_RESPONSE_ATTEMPTS ||
    maxAttemptsRaw > MAX_NO_RESPONSE_ATTEMPTS
  ) {
    errors.push(
      `عدد محاولات عدم الاستجابة قبل تدخل المعلم يجب أن يكون عدداً صحيحاً بين ${MIN_NO_RESPONSE_ATTEMPTS} و${MAX_NO_RESPONSE_ATTEMPTS}.`
    );
  }

  const strategyRaw =
    typeof input.defaultLinguisticStrategyForRepeatSpeech === 'string'
      ? input.defaultLinguisticStrategyForRepeatSpeech.trim()
      : '';
  if (!ALLOWED_REPEAT_STRATEGY_SET.has(strategyRaw)) {
    errors.push(
      'الاستراتيجية الافتراضية للمصاداة غير معتمدة. القيم المسموحة حصراً: core_reduction أو linguistic_modeling أو binary_choice_phrasing (ولا يُسمح بـ rhythmic_cloze هنا).'
    );
  }

  const playbackRateRaw = Number(input.recommendedSlowPlaybackRate);
  if (
    !Number.isFinite(playbackRateRaw) ||
    playbackRateRaw < MIN_SLOW_PLAYBACK_RATE ||
    playbackRateRaw > MAX_SLOW_PLAYBACK_RATE
  ) {
    errors.push(
      `سرعة الصوت البطيئة المقترحة يجب أن تكون ضمن النطاق ${MIN_SLOW_PLAYBACK_RATE.toFixed(
        2
      )} إلى ${MAX_SLOW_PLAYBACK_RATE.toFixed(2)}.`
    );
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    errors: [],
    sanitized: {
      autoMatchInitialPromptToLanguageLevel:
        input.autoMatchInitialPromptToLanguageLevel as boolean,
      maxNoResponseAttemptsBeforeDelegate: maxAttemptsRaw,
      enablePromptFadingAfterHumanHelp:
        input.enablePromptFadingAfterHumanHelp as boolean,
      defaultLinguisticStrategyForRepeatSpeech:
        strategyRaw as RepeatSpeechDefaultStrategy,
      allowRhythmicClozeForNonVerbal:
        input.allowRhythmicClozeForNonVerbal as boolean,
      recommendTwoCardReductionOnVisualDistraction:
        input.recommendTwoCardReductionOnVisualDistraction as boolean,
      recommendAudioSlowdownOnSoundSensitivity:
        input.recommendAudioSlowdownOnSoundSensitivity as boolean,
      recommendedSlowPlaybackRate: Number(playbackRateRaw.toFixed(2)),
    },
  };
}

/**
 * Returns a fresh copy of `DEFAULT_ADAPTIVE_POLICY` draft values.
 */
export function getDefaultPolicyDraft(): AdaptivePolicyDraft {
  return toPolicyDraft(DEFAULT_ADAPTIVE_POLICY);
}

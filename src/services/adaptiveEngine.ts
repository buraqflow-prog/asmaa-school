import {
  ActiveCommunicationChannel,
  ActivityId,
  AdaptivePolicyConfig,
  AdaptiveRecommendation,
  AdaptiveRuleId,
  AdaptiveTraceRecord,
  AttemptEvaluationInput,
  AttemptValidationIssue,
  AttemptValidationResult,
  BehaviorEvidenceDiscrepancy,
  ChildProfile,
  LanguageLevel,
  LinguisticStrategyId,
  ObjectiveEvidenceEvaluationResult,
  ObjectiveEvidenceKey,
  StepDefinition,
  StepObjectiveDefinition,
  TurnRecord,
  UiSensorySupportId,
} from '../types';

export const EVIDENCE_KEY_LABELS_AR: Record<ObjectiveEvidenceKey, string> = {
  greeting_response_provided: 'تقديم استجابة مناسبة للتحية',
  target_item_identified: 'تحديد العنصر المستهدف',
  waited_for_defined_period: 'الانتظار الهادئ حتى انتهاء الفترة المحددة',
  communication_directed_to_peer: 'توجيه التواصل نحو الزميل',
  joint_task_completed: 'إتمام المهمة المشتركة',
  closing_routine_acknowledged: 'التفاعل الهادئ مع روتين غلق النشاط',
  appropriate_channel_used: 'استخدام قناة التواصل المناسبة',
};

export const UI_SUPPORT_LABELS_AR: Record<UiSensorySupportId, string> = {
  visual_target_highlight: 'إبراز البطاقة المستهدفة بصرياً',
  two_card_reduction: 'تقليص البطاقات المعروضة إلى بطاقتين',
  motor_gesture_guidance: 'توجيه المعلم للإشارة أو النمذجة الحركية',
  audio_sensory_adjustment: 'تخفيض سرعة الصوت أو كتم النطق التلقائي',
  calm_break_pause: 'وقفة استراحة وتهدئة مع المعزز الهادئ',
};

export const LINGUISTIC_STRATEGY_LABELS_AR: Record<LinguisticStrategyId, string> = {
  core_reduction: 'تقليص الجملة إلى النواة الدلالية (فعل + اسم محسوس)',
  binary_choice_phrasing: 'صياغة التخيير الثنائي المباشر بين بطاقتين',
  linguistic_modeling: 'النمذجة اللغوية المباشرة بلسان المتكلم',
  rhythmic_cloze: 'الإكمال اللفظي الموجه',
};

/**
 * Computes a deterministic policy_version string from the active pedagogical rules.
 * - Changing `updated_at` alone NEVER alters `policy_version`.
 * - Changing any pedagogical rule threshold or boolean flag produces a distinct, reproducible version.
 */
export function computePolicyVersion(
  config: Omit<AdaptivePolicyConfig, 'policy_version' | 'updated_at'> | AdaptivePolicyConfig
): string {
  const isDefault =
    config.autoMatchInitialPromptToLanguageLevel === true &&
    config.maxNoResponseAttemptsBeforeDelegate === 2 &&
    config.enablePromptFadingAfterHumanHelp === true &&
    config.defaultLinguisticStrategyForRepeatSpeech === 'linguistic_modeling' &&
    config.allowRhythmicClozeForNonVerbal === false &&
    config.recommendTwoCardReductionOnVisualDistraction === true &&
    config.recommendAudioSlowdownOnSoundSensitivity === true &&
    Number(config.recommendedSlowPlaybackRate.toFixed(2)) === 0.75;

  if (isDefault) {
    return 'POLICY-v1.0-DEFAULT';
  }

  const stratCode =
    config.defaultLinguisticStrategyForRepeatSpeech === 'linguistic_modeling'
      ? 'LM'
      : config.defaultLinguisticStrategyForRepeatSpeech === 'binary_choice_phrasing'
      ? 'BC'
      : config.defaultLinguisticStrategyForRepeatSpeech === 'rhythmic_cloze'
      ? 'RCZ'
      : 'CR';

  const rateCode = Math.round(config.recommendedSlowPlaybackRate * 100);

  return [
    'POLICY-v1.0',
    `L${config.autoMatchInitialPromptToLanguageLevel ? 1 : 0}`,
    `NR${config.maxNoResponseAttemptsBeforeDelegate}`,
    `PF${config.enablePromptFadingAfterHumanHelp ? 1 : 0}`,
    stratCode,
    `RC${config.allowRhythmicClozeForNonVerbal ? 1 : 0}`,
    `VD${config.recommendTwoCardReductionOnVisualDistraction ? 1 : 0}`,
    `AS${config.recommendAudioSlowdownOnSoundSensitivity ? 1 : 0}`,
    `R${rateCode}`,
  ].join('_');
}

export const DEFAULT_ADAPTIVE_POLICY: AdaptivePolicyConfig = {
  policy_version: 'POLICY-v1.0-DEFAULT',
  updated_at: '2026-12-06T00:00:00.000Z',
  autoMatchInitialPromptToLanguageLevel: true,
  maxNoResponseAttemptsBeforeDelegate: 2,
  enablePromptFadingAfterHumanHelp: true,
  defaultLinguisticStrategyForRepeatSpeech: 'linguistic_modeling',
  allowRhythmicClozeForNonVerbal: false,
  recommendTwoCardReductionOnVisualDistraction: true,
  recommendAudioSlowdownOnSoundSensitivity: true,
  recommendedSlowPlaybackRate: 0.75,
};

/**
 * Selects the initial prompt for a step based on the child's language level
 * when `autoMatchInitialPromptToLanguageLevel` is enabled in the policy.
 */
export function getInitialAdaptedPrompt(
  step: Pick<StepDefinition, 'defaultPrompt' | 'initialPromptsByLevel'>,
  languageLevel: LanguageLevel,
  policyConfig: AdaptivePolicyConfig = DEFAULT_ADAPTIVE_POLICY
): { promptText: string; ruleBasedReason: string; ruleId: AdaptiveRuleId } {
  if (
    policyConfig.autoMatchInitialPromptToLanguageLevel &&
    step.initialPromptsByLevel &&
    step.initialPromptsByLevel[languageLevel]
  ) {
    return {
      promptText: step.initialPromptsByLevel[languageLevel],
      ruleId: 'R0_INITIAL_LEVEL_MATCH',
      ruleBasedReason: `تم اختيار التعليمة الافتتاحية الملائمة للمستوى اللغوي للطفل (المستوى ${languageLevel}) وفق سياسة التكيف (${policyConfig.policy_version}).`,
    };
  }
  return {
    promptText: step.defaultPrompt,
    ruleId: 'R0_INITIAL_LEVEL_MATCH',
    ruleBasedReason: 'تم عرض التعليمة الافتتاحية القياسية للخطوة.',
  };
}

/**
 * Builds the 5-part composite key indexing a child's history on a specific step objective.
 */
export function buildCompositeObjectiveKey(params: {
  child_id: string;
  activity_id: ActivityId;
  variation: string;
  step_id: number;
  objective_id: string;
}): string {
  return `${params.child_id}__${params.activity_id}__${params.variation}__step_${params.step_id}__${params.objective_id}`;
}

export type HistoryRecordItem =
  | AdaptiveTraceRecord
  | TurnRecord
  | {
      turn_id: string;
      child_id: string;
      activity_id: ActivityId;
      variation: string;
      step_id: number;
      objective_id?: string;
      composite_key?: string;
      observed_behavior?: AttemptEvaluationInput['observed_behavior'];
      response_type?: TurnRecord['response_type'];
      objective_achieved?: boolean;
      support_types?: AttemptEvaluationInput['support_types'];
      created_at: string;
    };

/**
 * Retrieves past attempts matching the same 5-part composite objective key,
 * ordered from most recent to oldest, strictly excluding `exclude_turn_id` if provided.
 */
export function getObjectiveHistory<T extends HistoryRecordItem>(
  records: T[],
  query: {
    child_id: string;
    activity_id: ActivityId;
    variation: string;
    step_id: number;
    objective_id: string;
    exclude_turn_id?: string;
  },
  limit = 5
): T[] {
  const targetKey = buildCompositeObjectiveKey(query);

  const matched = records.filter((rec) => {
    if (query.exclude_turn_id && rec.turn_id === query.exclude_turn_id) {
      return false;
    }
    if (rec.composite_key) {
      return rec.composite_key === targetKey;
    }
    const sameBase =
      rec.child_id === query.child_id &&
      rec.activity_id === query.activity_id &&
      rec.variation === query.variation &&
      rec.step_id === query.step_id;

    if (!sameBase) return false;
    if (rec.objective_id && rec.objective_id !== query.objective_id) {
      return false;
    }
    return true;
  });

  const sorted = [...matched].sort(
    (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
  );

  return limit > 0 ? sorted.slice(0, limit) : sorted;
}

/**
 * Evaluates the behavioral evidence checklist for a step objective
 * and detects any discrepancy between `observed_behavior` and `evidence_record`.
 */
export function evaluateObjectiveEvidence(
  input: AttemptEvaluationInput,
  objectiveDef: StepObjectiveDefinition
): ObjectiveEvidenceEvaluationResult {
  const required = objectiveDef.required_evidence || [];

  const metEvidence: ObjectiveEvidenceKey[] = required.filter(
    (key) => input.evidence_record[key] === true
  );
  const missingEvidence: ObjectiveEvidenceKey[] = required.filter(
    (key) => input.evidence_record[key] !== true
  );

  const hasMissingEvidence = missingEvidence.length > 0;
  const hasSomeMetEvidence = metEvidence.length > 0;
  const allEvidenceMet = !hasMissingEvidence && required.length > 0;
  const noEvidenceMet = metEvidence.length === 0;

  let behaviorEvidenceDiscrepancy: BehaviorEvidenceDiscrepancy = 'none';
  if (
    (input.observed_behavior === 'تحقق الهدف' || input.objective_achieved === true) &&
    hasMissingEvidence
  ) {
    behaviorEvidenceDiscrepancy = 'claimed_achieved_with_missing_evidence';
  } else if (allEvidenceMet && input.observed_behavior !== 'تحقق الهدف') {
    behaviorEvidenceDiscrepancy = 'all_evidence_met_but_behavior_not_achieved';
  }

  const suggestedObjectiveAchieved =
    input.observed_behavior === 'تحقق الهدف' && allEvidenceMet;

  let effectiveObjectiveAchieved = false;
  if (
    input.observed_behavior === 'عدم ظهور استجابة' ||
    input.observed_behavior === 'رفض النشاط'
  ) {
    effectiveObjectiveAchieved = false;
  } else if (
    input.observed_behavior === 'تحقق الهدف' &&
    allEvidenceMet &&
    input.objective_achieved !== false
  ) {
    effectiveObjectiveAchieved = true;
  } else if (
    input.teacher_overrode_achievement === true &&
    (input.note_text || '').trim().length >= 5 &&
    typeof input.objective_achieved === 'boolean'
  ) {
    effectiveObjectiveAchieved = input.objective_achieved;
  } else {
    effectiveObjectiveAchieved = false;
  }

  return {
    metEvidence,
    missingEvidence,
    hasMissingEvidence,
    hasSomeMetEvidence,
    allEvidenceMet,
    noEvidenceMet,
    suggestedObjectiveAchieved,
    effectiveObjectiveAchieved,
    behaviorEvidenceDiscrepancy,
  };
}

/**
 * Validates the consistency of the 6 orthogonal dimensions according to rules V1..V6.
 */
export function validateAttemptConsistency(
  input: AttemptEvaluationInput,
  objectiveDef?: StepObjectiveDefinition
): AttemptValidationResult {
  const blockingErrors: AttemptValidationIssue[] = [];
  const warnings: AttemptValidationIssue[] = [];
  let requiresTeacherOverrideNote = false;

  const hasActiveSupport = input.support_types.some((s) => s !== 'بدون دعم إضافي');

  // V1: Response Independence vs. Support Types
  if (input.response_independence === 'مستقل' && hasActiveSupport) {
    blockingErrors.push({
      ruleCode: 'V1',
      severity: 'error',
      field: 'response_independence',
      messageAr:
        'لا يمكن الجمع بين استقلالية الاستجابة (مستقل) ووجود دعم أو تلميح أو مساعدة بشرية فعلية في المحاولة نفسها.',
    });
  }

  if (input.response_independence === 'بمساعدة' && !hasActiveSupport) {
    blockingErrors.push({
      ruleCode: 'V1',
      severity: 'error',
      field: 'support_types',
      messageAr:
        'عند تسجيل الاستجابة (بمساعدة) يجب تحديد نوع الدعم الفعلي المقدم (تلميح بصري، تبسيط لغوي، إعادة، أو مساعدة بشرية).',
    });
  }

  // V2: No Response / Refusal vs. Objective Achievement & Independence
  if (
    input.observed_behavior === 'عدم ظهور استجابة' ||
    input.observed_behavior === 'رفض النشاط'
  ) {
    if (input.objective_achieved === true) {
      blockingErrors.push({
        ruleCode: 'V2',
        severity: 'error',
        field: 'objective_achieved',
        messageAr:
          'لا يمكن تسجيل تحقق الهدف التعليمي عند اختيار (عدم ظهور استجابة) أو (رفض النشاط).',
      });
    }
    if (input.response_independence !== 'لم تُلاحظ استجابة') {
      blockingErrors.push({
        ruleCode: 'V2',
        severity: 'error',
        field: 'response_independence',
        messageAr:
          'عند اختيار (عدم ظهور استجابة) أو (رفض النشاط) يجب أن تكون استقلالية الاستجابة: (لم تُلاحظ استجابة).',
      });
    }
  }

  if (
    input.observed_behavior === 'تحقق الهدف' &&
    input.response_independence === 'لم تُلاحظ استجابة'
  ) {
    blockingErrors.push({
      ruleCode: 'V2',
      severity: 'error',
      field: 'response_independence',
      messageAr:
        'عند اختيار (تحقق الهدف) يجب تحديد ما إذا كانت الاستجابة (مستقل) أو (بمساعدة)، ولا يصح اختيار (لم تُلاحظ استجابة).',
    });
  }

  // V3: Primary Support Type membership & mutual exclusion of 'بدون دعم إضافي'
  if (!Array.isArray(input.support_types) || input.support_types.length === 0) {
    blockingErrors.push({
      ruleCode: 'V3',
      severity: 'error',
      field: 'support_types',
      messageAr: 'يجب تحديد نوع الدعم المقدم (أو اختيار: بدون دعم إضافي).',
    });
  } else {
    if (!input.support_types.includes(input.primary_support_type)) {
      blockingErrors.push({
        ruleCode: 'V3',
        severity: 'error',
        field: 'primary_support_type',
        messageAr: 'نوع الدعم الأساسي يجب أن يكون أحد عناصر قائمة الدعم المختارة (support_types).',
      });
    }
    if (
      input.support_types.includes('بدون دعم إضافي') &&
      input.support_types.length > 1
    ) {
      blockingErrors.push({
        ruleCode: 'V3',
        severity: 'error',
        field: 'support_types',
        messageAr: 'لا يمكن الجمع بين (بدون دعم إضافي) وأنواع دعم فعلية في المحاولة نفسها.',
      });
    }
  }

  // V4: Primary Communication Channel membership & separation of inactive channel state
  if (input.communication_channels.length > 0) {
    if (
      input.primary_communication_channel === 'بدون قناة تواصل نشطة' ||
      !input.communication_channels.includes(
        input.primary_communication_channel as ActiveCommunicationChannel
      )
    ) {
      blockingErrors.push({
        ruleCode: 'V4',
        severity: 'error',
        field: 'primary_communication_channel',
        messageAr:
          'القناة التواصلية الأساسية يجب أن تكون موجودة داخل قنوات التواصل النشطة المختارة (communication_channels).',
      });
    }
  } else {
    if (input.primary_communication_channel !== 'بدون قناة تواصل نشطة') {
      blockingErrors.push({
        ruleCode: 'V4',
        severity: 'error',
        field: 'primary_communication_channel',
        messageAr:
          'عند عدم اختيار أي قناة تواصل نشطة، يجب أن تكون القناة الأساسية هي (بدون قناة تواصل نشطة).',
      });
    }
  }

  // V5: Sensory Context consistency
  if (
    input.sensory_context.includes('بيئة هادئة ومناسبة') &&
    input.sensory_context.some((s) => s !== 'بيئة هادئة ومناسبة')
  ) {
    blockingErrors.push({
      ruleCode: 'V5',
      severity: 'error',
      field: 'sensory_context',
      messageAr:
        'لا يمكن الجمع بين (بيئة هادئة ومناسبة) ومؤشرات الانزعاج الحسي أو التشتت في المحاولة نفسها.',
    });
  }

  // V6: Evidence Record vs. Observed Behavior consistency
  if (objectiveDef) {
    const evEval = evaluateObjectiveEvidence(input, objectiveDef);
    const hasExplanationNote = (input.note_text || '').trim().length >= 5;

    if (
      evEval.behaviorEvidenceDiscrepancy ===
      'claimed_achieved_with_missing_evidence'
    ) {
      const missingLabels = evEval.missingEvidence
        .map((k) => EVIDENCE_KEY_LABELS_AR[k])
        .join('، ');
      if (input.teacher_overrode_achievement && hasExplanationNote) {
        warnings.push({
          ruleCode: 'V6',
          severity: 'warning',
          field: 'evidence_record',
          messageAr: `تم تجاوز نقص الأدلة (${missingLabels}) بناءً على اعتماد المعلم التفسيري الموثق في الملاحظة.`,
        });
      } else {
        requiresTeacherOverrideNote = true;
        blockingErrors.push({
          ruleCode: 'V6',
          severity: 'error',
          field: 'evidence_record',
          messageAr: `لا يتطابق اختيار (تحقق الهدف) مع وجود أدلة سلوكية ناقصة (${missingLabels}). يرجى استكمال الأدلة أو تغيير السلوك إلى (محاولة جزئية) أو تفعيل التجاوز التفسيري مع ملاحظة.`,
        });
      }
    } else if (
      evEval.behaviorEvidenceDiscrepancy ===
      'all_evidence_met_but_behavior_not_achieved'
    ) {
      if (input.teacher_overrode_achievement && hasExplanationNote) {
        warnings.push({
          ruleCode: 'V6',
          severity: 'warning',
          field: 'observed_behavior',
          messageAr:
            'جميع الأدلة الإجرائية محددة مع تسجيل سلوك غير مكتمل بتفسير موثق من المعلم.',
        });
      } else {
        requiresTeacherOverrideNote = true;
        warnings.push({
          ruleCode: 'V6',
          severity: 'warning',
          field: 'observed_behavior',
          messageAr:
            'تم تحديد جميع أدلة الهدف بينما السلوك المسجل ليس (تحقق الهدف)؛ سيعتبر المحرك الهدف غير مكتمل ما لم يؤكد المعلم تحقق الهدف.',
        });
      }
    }
  }

  return {
    valid: blockingErrors.length === 0,
    blockingErrors,
    warnings,
    requiresTeacherOverrideNote,
  };
}

export interface EvaluateAttemptParams {
  attemptInput: AttemptEvaluationInput;
  objectiveDef: StepObjectiveDefinition;
  child?: Pick<
    ChildProfile,
    'child_id' | 'language_level' | 'communication_mode' | 'wait_time' | 'preferences'
  >;
  previousHistory?: HistoryRecordItem[];
  currentTurnId?: string;
  policyConfig?: AdaptivePolicyConfig;
}

/**
 * Counts consecutive prior attempts with no response without double-counting the current turn.
 */
function countConsecutiveNoResponses(
  attemptInput: AttemptEvaluationInput,
  previousHistory: HistoryRecordItem[] = [],
  currentTurnId?: string
): number {
  if (attemptInput.observed_behavior !== 'عدم ظهور استجابة') {
    return 0;
  }

  let priorCount = 0;
  for (const item of previousHistory) {
    if (currentTurnId && item.turn_id === currentTurnId) {
      continue;
    }
    const isNoResponse =
      item.observed_behavior === 'عدم ظهور استجابة' ||
      (!item.observed_behavior &&
        'response_type' in item &&
        item.response_type === 'صمت / انتظار هادئ' &&
        !item.objective_achieved);

    if (isNoResponse) {
      priorCount += 1;
    } else {
      break;
    }
  }

  return priorCount + 1;
}

/**
 * Executes the 4-Tier Priority Pedagogical Rule Engine (v2.2) and produces
 * an explainable, deterministic `AdaptiveRecommendation` without calling Gemini.
 */
export function evaluateAttemptAndRecommend(
  params: EvaluateAttemptParams
): AdaptiveRecommendation {
  const {
    attemptInput,
    objectiveDef,
    child,
    previousHistory = [],
    currentTurnId,
    policyConfig = DEFAULT_ADAPTIVE_POLICY,
  } = params;

  const policyVersion = computePolicyVersion(policyConfig);
  const validation = validateAttemptConsistency(attemptInput, objectiveDef);
  const evidenceEvaluation = evaluateObjectiveEvidence(attemptInput, objectiveDef);
  const consecutiveNoResponseCount = countConsecutiveNoResponses(
    attemptInput,
    previousHistory,
    currentTurnId
  );

  // ==================== TIER 1: BREAK, REFUSAL, OR EXHAUSTION (HARD GATE) ====================
  const hasBreakRequest = attemptInput.child_requests.includes('طلب الاستراحة');
  const isRefusal = attemptInput.observed_behavior === 'رفض النشاط';
  const isExhausted = attemptInput.sensory_context.includes('إجهاد / حاجة للحركة');

  if (hasBreakRequest || isRefusal || isExhausted) {
    const uiSupports: UiSensorySupportId[] = ['calm_break_pause'];
    const secondaryRuleIds: AdaptiveRuleId[] = [];
    const triggers: string[] = [];

    if (hasBreakRequest) triggers.push('طلب الاستراحة');
    if (isRefusal) triggers.push('رفض النشاط');
    if (isExhausted) triggers.push('إجهاد / حاجة للحركة');

    if (
      attemptInput.sensory_context.includes('انزعاج من الصوت') &&
      policyConfig.recommendAudioSlowdownOnSoundSensitivity
    ) {
      uiSupports.push('audio_sensory_adjustment');
      secondaryRuleIds.push('R2_SENSORY_AUDIO');
      triggers.push('انزعاج من الصوت');
    }

    const reinforcerNote = child?.preferences?.calm_reinforcer
      ? ` مع تقديم المعزز الهادئ (${child.preferences.calm_reinforcer})`
      : '';

    const partialPrefix =
      attemptInput.observed_behavior === 'محاولة جزئية'
        ? 'على الرغم من رصد محاولة جزئية، فإن الأولوية القصوى هي استجابةً لـ'
        : 'بناءً على تسجيل';

    const ruleBasedReason = `${partialPrefix} (${triggers.join(' + ')})؛ يوصي النظام بمنح الطفل وقفة تهدئة واستراحة فورية${reinforcerNote} دون توليد تعليمات جديدة احتراماً لإرادته وعدم الإلحاح.`;

    return {
      primaryRuleId: 'R1_BREAK_OR_REFUSAL',
      secondaryRuleIds,
      triggeredRuleIds: ['R1_BREAK_OR_REFUSAL', ...secondaryRuleIds],
      recommendedUiSupports: uiSupports,
      recommendedLinguisticStrategy: null,
      canInvokeGemini: false,
      stepAction: 'pause_or_skip_turn',
      ruleBasedReason,
      evidenceEvaluation,
      validation,
      policy_version: policyVersion,
      consecutiveNoResponseCount,
    };
  }

  // ==================== TIER 2: SENSORY & ENVIRONMENTAL COMFORT ====================
  const sensorySupports: UiSensorySupportId[] = [];
  const sensoryRuleIds: AdaptiveRuleId[] = [];
  const sensoryReasons: string[] = [];

  if (
    attemptInput.sensory_context.includes('انزعاج من الصوت') &&
    policyConfig.recommendAudioSlowdownOnSoundSensitivity
  ) {
    sensorySupports.push('audio_sensory_adjustment');
    sensoryRuleIds.push('R2_SENSORY_AUDIO');
    sensoryReasons.push(
      `رصد (انزعاج من الصوت) مما يستدعي تخفيض سرعة النطق إلى (${policyConfig.recommendedSlowPlaybackRate}x) أو كتم الصوت التلقائي`
    );
  }

  if (
    attemptInput.sensory_context.includes('تشتت بصري من البطاقات') &&
    policyConfig.recommendTwoCardReductionOnVisualDistraction
  ) {
    sensorySupports.push('two_card_reduction');
    sensoryRuleIds.push('R2_SENSORY_VISUAL');
    sensoryReasons.push(
      'رصد (تشتت بصري من البطاقات) مما يستدعي تقليص الخيارات المعروضة إلى بطاقتين فقط'
    );
  }

  // ==================== TIER 3: OBJECTIVE ACHIEVEMENT ====================
  if (evidenceEvaluation.effectiveObjectiveAchieved) {
    const usedHumanHelp =
      attemptInput.response_independence === 'بمساعدة' &&
      attemptInput.support_types.includes('مساعدة بشرية');

    if (usedHumanHelp && policyConfig.enablePromptFadingAfterHumanHelp) {
      const mergedSupports = Array.from(
        new Set<UiSensorySupportId>([...sensorySupports, 'visual_target_highlight'])
      );
      const secondary = [...sensoryRuleIds];
      const sensoryPrefix =
        sensoryReasons.length > 0 ? `مع مراعاة ${sensoryReasons.join(' و')}؛ ` : '';

      return {
        primaryRuleId: 'R4_PROMPT_FADING',
        secondaryRuleIds: secondary,
        triggeredRuleIds: ['R4_PROMPT_FADING', ...secondary],
        recommendedUiSupports: mergedSupports,
        recommendedLinguisticStrategy: 'core_reduction',
        canInvokeGemini: true,
        stepAction: 'prompt_fading_retry_or_advance',
        ruleBasedReason: `${sensoryPrefix}أنجز الطفل الهدف التعليمي (${objectiveDef.objective_title}) بمساعدة بشرية؛ وفق قاعدة تلاشي المساعدة التدريجي (Prompt Fading)، يُقترح تخيير المعلم بين محاولة تثبيت سريعة بدعم أخف (تلميح بصري فقط مع جملة مختصرة) أو الانتقال للخطوة التالية.`,
        evidenceEvaluation,
        validation,
        policy_version: policyVersion,
        consecutiveNoResponseCount: 0,
      };
    }

    const channelSummary =
      attemptInput.communication_channels.length > 0
        ? attemptInput.communication_channels.join(' + ')
        : attemptInput.primary_communication_channel;

    const sensorySuffix =
      sensoryReasons.length > 0
        ? `، مع التوصية بتطبيق التعديل الحسي المقترح (${sensoryReasons.join(' و')}) للخطوة القادمة.`
        : '.';

    return {
      primaryRuleId: 'R3_OBJECTIVE_ACHIEVED',
      secondaryRuleIds: [...sensoryRuleIds],
      triggeredRuleIds: ['R3_OBJECTIVE_ACHIEVED', ...sensoryRuleIds],
      recommendedUiSupports: [...sensorySupports],
      recommendedLinguisticStrategy: null,
      canInvokeGemini: false,
      stepAction: 'advance_or_rotate',
      ruleBasedReason: `حقق الطفل الهدف التعليمي (${objectiveDef.objective_title}) (${attemptInput.response_independence}) عبر قناة (${channelSummary}) مع استيفاء الأدلة السلوكية المطلوبة؛ يوصى بالتعزيز الهادئ والانتقال دون رفع مستوى الصعوبة تلقائياً${sensorySuffix}`,
      evidenceEvaluation,
      validation,
      policy_version: policyVersion,
      consecutiveNoResponseCount: 0,
    };
  }

  // ==================== TIER 4: EXHAUSTIVE PEDAGOGICAL, LINGUISTIC & VISUAL SUPPORT ====================
  let tier4RuleId: AdaptiveRuleId = 'R5_PARTIAL_OR_MISSING_EVIDENCE';
  let tier4UiSupports: UiSensorySupportId[] = [];
  let linguisticStrategy: LinguisticStrategyId = 'core_reduction';
  let tier4Reason = '';

  const hasHelpRequest = attemptInput.child_requests.includes('طلب المساعدة');
  const hasRepeatRequest = attemptInput.child_requests.includes('طلب إعادة التعليمات');

  // Branch 4a: Repeated speech / Echolalia without objective achievement
  if (attemptInput.observed_behavior === 'تكرار اللفظ (مصاداة)') {
    tier4RuleId = 'R6_REPEAT_SPEECH';
    tier4UiSupports = ['visual_target_highlight'];
    linguisticStrategy = policyConfig.defaultLinguisticStrategyForRepeatSpeech;
    tier4Reason = `سُجل تكرار لفظي للتعليمة دون اكتمال الهدف التعليمي (${objectiveDef.objective_title})؛ يوصى بإبراز البطاقة المستهدفة بصرياً لربط الصوت بالمدلول البصري مع تقديم صياغة (${LINGUISTIC_STRATEGY_LABELS_AR[linguisticStrategy]}) وفق إعدادات المعلم.`;
  }
  // Branch 4b: No response observed
  else if (attemptInput.observed_behavior === 'عدم ظهور استجابة') {
    if (
      consecutiveNoResponseCount >=
      policyConfig.maxNoResponseAttemptsBeforeDelegate
    ) {
      tier4RuleId = 'R8_DELEGATE_HUMAN_HELP';
      tier4UiSupports = ['motor_gesture_guidance', 'visual_target_highlight'];
      linguisticStrategy = 'core_reduction';
      tier4Reason = `تكرر عدم ظهور الاستجابة (${consecutiveNoResponseCount} مرات، وهو الحد المحدد في السياسة التربوية لتفويض المساعدة البشرية)؛ يوصى بتدخل المعلم المباشر بالنمذجة الحركية أو الإشارة نحو الهدف مع أقصر صياغة لغوية ممكنة.`;
    } else {
      tier4RuleId = 'R7_NO_RESPONSE_SCAFFOLD';
      if (hasHelpRequest) {
        tier4UiSupports = ['two_card_reduction', 'visual_target_highlight'];
        linguisticStrategy = 'binary_choice_phrasing';
        tier4Reason = `لم تظهر استجابة للمهمة مع مبادرة الطفل بـ (طلب المساعدة)؛ يوصى بتقليص البطاقات إلى بطاقتين وإبراز البطاقة المستهدفة مع تقديم صياغة تخيير ثنائي واضح.`;
      } else {
        tier4UiSupports =
          consecutiveNoResponseCount > 1
            ? ['two_card_reduction', 'visual_target_highlight']
            : ['visual_target_highlight'];
        linguisticStrategy = 'core_reduction';
        tier4Reason = `لم تظهر استجابة في المحاولة رقم (${consecutiveNoResponseCount}) لهذا الهدف (مع التأكيد أن الصمت أو زمن الانتظار لا يُعد فشلاً)؛ يوصى بإبراز البطاقة المستهدفة بصرياً وتبسيط التعليمة إلى جملة قصيرة مكونة من فعل واسم محسوس.`;
      }
    }
  }
  // Branch 4c: Partial attempt OR any missing evidence on the objective
  else if (
    attemptInput.observed_behavior === 'محاولة جزئية' ||
    evidenceEvaluation.hasMissingEvidence
  ) {
    tier4RuleId = 'R5_PARTIAL_OR_MISSING_EVIDENCE';
    const metLabels =
      evidenceEvaluation.metEvidence.length > 0
        ? evidenceEvaluation.metEvidence
            .map((k) => EVIDENCE_KEY_LABELS_AR[k])
            .join('، ')
        : 'لا يوجد دليل مكتمل بعد';
    const missingLabels =
      evidenceEvaluation.missingEvidence.length > 0
        ? evidenceEvaluation.missingEvidence
            .map((k) => EVIDENCE_KEY_LABELS_AR[k])
            .join('، ')
        : 'إتمام الاستجابة المستهدفة';

    const missingPeerOrJoint =
      evidenceEvaluation.missingEvidence.includes('communication_directed_to_peer') ||
      evidenceEvaluation.missingEvidence.includes('joint_task_completed');

    if (missingPeerOrJoint) {
      tier4UiSupports = ['motor_gesture_guidance', 'visual_target_highlight'];
      linguisticStrategy = 'core_reduction';
      tier4Reason = `أظهر الطفل تقدماً جزئياً (الأدلة المستوفاة: ${metLabels})، وينقص لإتمام الهدف المركب دليل (${missingLabels})؛ يوصى بتوجيه إشارة هادئة من المعلم نحو الزميل وإبراز البطاقة مع جملة قصيرة مباشرة.`;
    } else {
      tier4UiSupports = ['visual_target_highlight', 'two_card_reduction'];
      linguisticStrategy = 'binary_choice_phrasing';
      tier4Reason = `أظهر الطفل محاولة جزئية (الأدلة المستوفاة: ${metLabels}، وينقص: ${missingLabels})؛ يوصى بتقليص الخيارات إلى بطاقتين وإبراز البطاقة المستهدفة مع تقديم صياغة تخيير ثنائي مباشر.`;
    }
  }
  // Branch 4d: Exhaustive Fallback (e.g. all procedural evidence checked, but teacher marked behavior as non-achieved for qualitative refinement)
  else {
    tier4RuleId = 'R5_BEHAVIORAL_REFINEMENT';
    tier4UiSupports = ['visual_target_highlight'];
    linguisticStrategy = 'core_reduction';
    tier4Reason = `حضرت الأدلة الإجرائية للخطوة مع تسجيل المعلم للحاجة إلى تثبيت جودة الاستجابة السلوكية (${attemptInput.observed_behavior})؛ يوصى بإبراز البطاقة المستهدفة وتقديم صياغة مبسطة ومباشرة.`;
  }

  if (hasRepeatRequest && !tier4Reason.includes('طلب إعادة التعليمات')) {
    tier4Reason += ' (مع مراعاة طلب الطفل لإعادة التعليمات بهدوء).';
  }

  // Guard: Non-verbal ('بصري / بطاقات') children should not receive rhythmic_cloze unless explicitly allowed
  if (
    child?.communication_mode === 'بصري / بطاقات' &&
    linguisticStrategy === 'rhythmic_cloze' &&
    !policyConfig.allowRhythmicClozeForNonVerbal
  ) {
    linguisticStrategy = 'core_reduction';
  }

  // Compatible Merge of Tier 2 Sensory Supports + Tier 4 Pedagogical Supports
  const mergedUiSupports = Array.from(
    new Set<UiSensorySupportId>([...sensorySupports, ...tier4UiSupports])
  );

  let primaryRuleId: AdaptiveRuleId = tier4RuleId;
  let secondaryRuleIds: AdaptiveRuleId[] = [...sensoryRuleIds];

  // If sensory distraction/discomfort was the primary trigger alongside a first no-response help request, keep both clearly linked
  if (
    sensoryRuleIds.length > 0 &&
    attemptInput.observed_behavior === 'عدم ظهور استجابة' &&
    hasHelpRequest
  ) {
    primaryRuleId = sensoryRuleIds[0];
    secondaryRuleIds = [...sensoryRuleIds.slice(1), tier4RuleId];
  }

  const triggeredRuleIds = Array.from(
    new Set<AdaptiveRuleId>([primaryRuleId, ...secondaryRuleIds])
  );

  const combinedReason =
    sensoryReasons.length > 0
      ? `نظراً لـ ${sensoryReasons.join(' و')}، وبالتزامن مع تحليل المحاولة: ${tier4Reason}`
      : tier4Reason;

  return {
    primaryRuleId,
    secondaryRuleIds,
    triggeredRuleIds,
    recommendedUiSupports: mergedUiSupports,
    recommendedLinguisticStrategy: linguisticStrategy,
    canInvokeGemini: linguisticStrategy !== null,
    stepAction: 'stay_and_retry',
    ruleBasedReason: combinedReason,
    evidenceEvaluation,
    validation,
    policy_version: policyVersion,
    consecutiveNoResponseCount,
  };
}

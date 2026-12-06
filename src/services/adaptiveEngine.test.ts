import {
  ACTIVITIES_CURRICULUM,
  getCurriculumStep,
  validateOutput,
} from '../data/curriculum';
import {
  buildCompositeObjectiveKey,
  computePolicyVersion,
  DEFAULT_ADAPTIVE_POLICY,
  evaluateAttemptAndRecommend,
  evaluateObjectiveEvidence,
  getInitialAdaptedPrompt,
  getObjectiveHistory,
  HistoryRecordItem,
  validateAttemptConsistency,
} from './adaptiveEngine';
import {
  AdaptivePolicyConfig,
  AttemptEvaluationInput,
  ChildProfile,
} from '../types';

function assertCondition(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

const SAMPLE_CHILD: ChildProfile = {
  child_id: 'CH-101',
  alias: 'نجم 1',
  avatar_symbol: '🌟',
  age_band: '6-8',
  communication_mode: 'بصري / بطاقات',
  language_level: 1,
  wait_time: 10,
  preferences: {
    sensory_notes: 'يفضل الهدوء التام',
    calm_reinforcer: 'نجمة ذهبية هادئة',
    avoid_triggers: 'الأصوات المفاجئة',
  },
  created_at: '2026-12-01T00:00:00.000Z',
};

export function runPhase1Tests(): { passed: number; results: string[] } {
  const results: string[] = [];
  let passed = 0;

  function test(name: string, fn: () => void) {
    fn();
    passed += 1;
    results.push(`PASS [${passed}]: ${name}`);
  }

  const greetStep1 = getCurriculumStep('greeting', 'تحية الصباح', 1)!;
  const compoundPartStep2 = getCurriculumStep(
    'classroom_participation',
    'أدوات مدرسية',
    2
  )!;

  // 1. استجابة مستقلة صحيحة
  test('1. استجابة مستقلة صحيحة (Independent successful response -> R3_OBJECTIVE_ACHIEVED)', () => {
    const input: AttemptEvaluationInput = {
      observed_behavior: 'تحقق الهدف',
      communication_channels: ['اختيار صورة', 'إشارة'],
      primary_communication_channel: 'اختيار صورة',
      response_independence: 'مستقل',
      support_types: ['بدون دعم إضافي'],
      primary_support_type: 'بدون دعم إضافي',
      child_requests: [],
      sensory_context: ['بيئة هادئة ومناسبة'],
      evidence_record: {
        greeting_response_provided: true,
        appropriate_channel_used: true,
      },
      objective_achieved: true,
    };

    const rec = evaluateAttemptAndRecommend({
      attemptInput: input,
      objectiveDef: greetStep1.objective,
      child: SAMPLE_CHILD,
    });

    assertCondition(rec.validation.valid === true, 'Validation must pass');
    assertCondition(
      rec.primaryRuleId === 'R3_OBJECTIVE_ACHIEVED',
      `Expected R3_OBJECTIVE_ACHIEVED, got ${rec.primaryRuleId}`
    );
    assertCondition(rec.canInvokeGemini === false, 'Must not invoke Gemini on independent success');
    assertCondition(rec.stepAction === 'advance_or_rotate', 'Must recommend advance_or_rotate');
    assertCondition(
      rec.ruleBasedReason.includes('دون رفع مستوى الصعوبة تلقائياً'),
      'Must explicitly state no automatic difficulty increase'
    );
  });

  // 2. استجابة بمساعدة بشرية
  test('2. استجابة بمساعدة بشرية (Assisted response with human help -> R4_PROMPT_FADING)', () => {
    const input: AttemptEvaluationInput = {
      observed_behavior: 'تحقق الهدف',
      communication_channels: ['إشارة'],
      primary_communication_channel: 'إشارة',
      response_independence: 'بمساعدة',
      support_types: ['مساعدة بشرية', 'تلميح بصري'],
      primary_support_type: 'مساعدة بشرية',
      child_requests: [],
      sensory_context: ['بيئة هادئة ومناسبة'],
      evidence_record: {
        greeting_response_provided: true,
        appropriate_channel_used: true,
      },
      objective_achieved: true,
    };

    const rec = evaluateAttemptAndRecommend({
      attemptInput: input,
      objectiveDef: greetStep1.objective,
      child: SAMPLE_CHILD,
    });

    assertCondition(rec.validation.valid === true, 'Validation must pass');
    assertCondition(
      rec.primaryRuleId === 'R4_PROMPT_FADING',
      `Expected R4_PROMPT_FADING, got ${rec.primaryRuleId}`
    );
    assertCondition(
      rec.stepAction === 'prompt_fading_retry_or_advance',
      'Must offer prompt fading retry or advance'
    );
    assertCondition(
      rec.recommendedUiSupports.includes('visual_target_highlight'),
      'Must recommend visual_target_highlight as faded support'
    );
  });

  // 3. عدم ظهور استجابة (مفردة ومتكررة دون مضاعفة احتساب المحاولة الحالية)
  test('3. عدم ظهور استجابة (No response -> R7 on attempt 1, R8 on attempt 2, no double counting)', () => {
    const input: AttemptEvaluationInput = {
      observed_behavior: 'عدم ظهور استجابة',
      communication_channels: [],
      primary_communication_channel: 'بدون قناة تواصل نشطة',
      response_independence: 'لم تُلاحظ استجابة',
      support_types: ['بدون دعم إضافي'],
      primary_support_type: 'بدون دعم إضافي',
      child_requests: [],
      sensory_context: ['بيئة هادئة ومناسبة'],
      evidence_record: {
        greeting_response_provided: false,
        appropriate_channel_used: false,
      },
      objective_achieved: false,
      wait_elapsed_sec: 18, // Exceeded wait_time (10s), must NOT be treated as failure
    };

    // First attempt ( even if currentTurnId is already in previousHistory, it must be excluded )
    const historyWithCurrentOnly: HistoryRecordItem[] = [
      {
        turn_id: 'TRN-CURRENT',
        child_id: 'CH-101',
        activity_id: 'greeting',
        variation: 'تحية الصباح',
        step_id: 1,
        objective_id: 'OBJ_GREET_MORN_S1',
        observed_behavior: 'عدم ظهور استجابة',
        created_at: '2026-12-06T10:00:00.000Z',
      },
    ];

    const rec1 = evaluateAttemptAndRecommend({
      attemptInput: input,
      objectiveDef: greetStep1.objective,
      child: SAMPLE_CHILD,
      previousHistory: historyWithCurrentOnly,
      currentTurnId: 'TRN-CURRENT',
    });

    assertCondition(
      rec1.consecutiveNoResponseCount === 1,
      `Expected consecutiveNoResponseCount = 1, got ${rec1.consecutiveNoResponseCount}`
    );
    assertCondition(
      rec1.primaryRuleId === 'R7_NO_RESPONSE_SCAFFOLD',
      `Expected R7_NO_RESPONSE_SCAFFOLD, got ${rec1.primaryRuleId}`
    );

    // Second consecutive attempt (with 1 prior distinct turn)
    const historyWithOnePrior: HistoryRecordItem[] = [
      {
        turn_id: 'TRN-PRIOR-1',
        child_id: 'CH-101',
        activity_id: 'greeting',
        variation: 'تحية الصباح',
        step_id: 1,
        objective_id: 'OBJ_GREET_MORN_S1',
        observed_behavior: 'عدم ظهور استجابة',
        created_at: '2026-12-06T09:58:00.000Z',
      },
    ];

    const rec2 = evaluateAttemptAndRecommend({
      attemptInput: input,
      objectiveDef: greetStep1.objective,
      child: SAMPLE_CHILD,
      previousHistory: historyWithOnePrior,
      currentTurnId: 'TRN-CURRENT-2',
    });

    assertCondition(
      rec2.consecutiveNoResponseCount === 2,
      `Expected consecutiveNoResponseCount = 2, got ${rec2.consecutiveNoResponseCount}`
    );
    assertCondition(
      rec2.primaryRuleId === 'R8_DELEGATE_HUMAN_HELP',
      `Expected R8_DELEGATE_HUMAN_HELP, got ${rec2.primaryRuleId}`
    );
    assertCondition(
      rec2.recommendedUiSupports.includes('motor_gesture_guidance'),
      'Must recommend motor_gesture_guidance when reaching threshold'
    );
  });

  // 4. طلب استراحة مع محاولة جزئية
  test('4. طلب استراحة مع محاولة جزئية (Break request overrides partial attempt -> Tier 1 Hard Gate)', () => {
    const input: AttemptEvaluationInput = {
      observed_behavior: 'محاولة جزئية',
      communication_channels: ['إشارة'],
      primary_communication_channel: 'إشارة',
      response_independence: 'مستقل',
      support_types: ['بدون دعم إضافي'],
      primary_support_type: 'بدون دعم إضافي',
      child_requests: ['طلب الاستراحة'],
      sensory_context: ['انزعاج من الصوت'],
      evidence_record: {
        greeting_response_provided: false,
        appropriate_channel_used: true,
      },
      objective_achieved: false,
    };

    const rec = evaluateAttemptAndRecommend({
      attemptInput: input,
      objectiveDef: greetStep1.objective,
      child: SAMPLE_CHILD,
    });

    assertCondition(
      rec.primaryRuleId === 'R1_BREAK_OR_REFUSAL',
      `Expected R1_BREAK_OR_REFUSAL, got ${rec.primaryRuleId}`
    );
    assertCondition(
      rec.recommendedUiSupports.includes('calm_break_pause') &&
        rec.recommendedUiSupports.includes('audio_sensory_adjustment'),
      'Must include calm_break_pause and protective audio_sensory_adjustment'
    );
    assertCondition(rec.stepAction === 'pause_or_skip_turn', 'Must pause or skip turn');
  });

  // 5. طلب مساعدة مع تشتت بصري
  test('5. طلب مساعدة مع تشتت بصري (Help request + visual distraction merges Tier 2 & Tier 4)', () => {
    const input: AttemptEvaluationInput = {
      observed_behavior: 'عدم ظهور استجابة',
      communication_channels: ['إشارة'],
      primary_communication_channel: 'إشارة',
      response_independence: 'لم تُلاحظ استجابة',
      support_types: ['بدون دعم إضافي'],
      primary_support_type: 'بدون دعم إضافي',
      child_requests: ['طلب المساعدة'],
      sensory_context: ['تشتت بصري من البطاقات'],
      evidence_record: {
        greeting_response_provided: false,
        appropriate_channel_used: false,
      },
      objective_achieved: false,
    };

    const rec = evaluateAttemptAndRecommend({
      attemptInput: input,
      objectiveDef: greetStep1.objective,
      child: SAMPLE_CHILD,
    });

    assertCondition(
      rec.recommendedUiSupports.includes('two_card_reduction') &&
        rec.recommendedUiSupports.includes('visual_target_highlight'),
      'Must merge two_card_reduction and visual_target_highlight without duplicates'
    );
    assertCondition(
      rec.recommendedLinguisticStrategy === 'binary_choice_phrasing',
      `Expected binary_choice_phrasing, got ${rec.recommendedLinguisticStrategy}`
    );
    assertCondition(rec.canInvokeGemini === true, 'Must allow Gemini for binary_choice_phrasing');
  });

  // 6. نجاح هدف مركب دون تحقق التعاون مع الزميل
  test('6. نجاح هدف مركب دون تحقق التعاون مع الزميل (Compound objective missing peer cooperation evidence)', () => {
    const input: AttemptEvaluationInput = {
      observed_behavior: 'محاولة جزئية',
      communication_channels: ['اختيار صورة'],
      primary_communication_channel: 'اختيار صورة',
      response_independence: 'مستقل',
      support_types: ['بدون دعم إضافي'],
      primary_support_type: 'بدون دعم إضافي',
      child_requests: [],
      sensory_context: ['بيئة هادئة ومناسبة'],
      evidence_record: {
        target_item_identified: true,
        appropriate_channel_used: true,
        communication_directed_to_peer: false,
        joint_task_completed: false,
      },
      objective_achieved: false,
    };

    const rec = evaluateAttemptAndRecommend({
      attemptInput: input,
      objectiveDef: compoundPartStep2.objective,
      child: SAMPLE_CHILD,
    });

    assertCondition(
      rec.evidenceEvaluation.effectiveObjectiveAchieved === false,
      'Compound objective must NOT be marked achieved when peer cooperation is false'
    );
    assertCondition(
      rec.primaryRuleId === 'R5_PARTIAL_OR_MISSING_EVIDENCE',
      `Expected R5_PARTIAL_OR_MISSING_EVIDENCE, got ${rec.primaryRuleId}`
    );
    assertCondition(
      rec.recommendedUiSupports.includes('motor_gesture_guidance'),
      'Must recommend motor_gesture_guidance to guide peer interaction'
    );
  });

  // 7. اجتماع انزعاج صوتي مع محاولة جزئية
  test('7. اجتماع انزعاج صوتي مع محاولة جزئية (Sound sensitivity + partial attempt compatible merge)', () => {
    const input: AttemptEvaluationInput = {
      observed_behavior: 'محاولة جزئية',
      communication_channels: ['اختيار صورة'],
      primary_communication_channel: 'اختيار صورة',
      response_independence: 'مستقل',
      support_types: ['بدون دعم إضافي'],
      primary_support_type: 'بدون دعم إضافي',
      child_requests: [],
      sensory_context: ['انزعاج من الصوت'],
      evidence_record: {
        greeting_response_provided: false,
        appropriate_channel_used: true,
      },
      objective_achieved: false,
    };

    const rec = evaluateAttemptAndRecommend({
      attemptInput: input,
      objectiveDef: greetStep1.objective,
      child: SAMPLE_CHILD,
    });

    assertCondition(
      rec.triggeredRuleIds.includes('R2_SENSORY_AUDIO') &&
        rec.triggeredRuleIds.includes('R5_PARTIAL_OR_MISSING_EVIDENCE'),
      'Must trigger both R2_SENSORY_AUDIO and R5_PARTIAL_OR_MISSING_EVIDENCE'
    );
    assertCondition(
      rec.recommendedUiSupports.includes('audio_sensory_adjustment') &&
        rec.recommendedUiSupports.includes('visual_target_highlight'),
      'Must merge audio_sensory_adjustment and visual_target_highlight'
    );
  });

  // 8. منع Gemini عند طلب الاستراحة أو رفض النشاط
  test('8. منع Gemini عند طلب الاستراحة أو الرفض (canInvokeGemini === false & strategy === null)', () => {
    const input: AttemptEvaluationInput = {
      observed_behavior: 'رفض النشاط',
      communication_channels: [],
      primary_communication_channel: 'بدون قناة تواصل نشطة',
      response_independence: 'لم تُلاحظ استجابة',
      support_types: ['بدون دعم إضافي'],
      primary_support_type: 'بدون دعم إضافي',
      child_requests: ['طلب الاستراحة'],
      sensory_context: ['إجهاد / حاجة للحركة'],
      evidence_record: {
        greeting_response_provided: false,
        appropriate_channel_used: false,
      },
      objective_achieved: false,
    };

    const rec = evaluateAttemptAndRecommend({
      attemptInput: input,
      objectiveDef: greetStep1.objective,
      child: SAMPLE_CHILD,
    });

    assertCondition(rec.canInvokeGemini === false, 'canInvokeGemini must be false');
    assertCondition(
      rec.recommendedLinguisticStrategy === null,
      'recommendedLinguisticStrategy must be null'
    );
  });

  // 9. منع التناقض بين الاستقلالية والدعم (Rule V1)
  test('9. منع التناقض بين الاستقلالية والدعم (Rule V1 blocks independent + human help/visual hint)', () => {
    const contradictoryInput: AttemptEvaluationInput = {
      observed_behavior: 'تحقق الهدف',
      communication_channels: ['اختيار صورة'],
      primary_communication_channel: 'اختيار صورة',
      response_independence: 'مستقل',
      support_types: ['مساعدة بشرية'],
      primary_support_type: 'مساعدة بشرية',
      child_requests: [],
      sensory_context: ['بيئة هادئة ومناسبة'],
      evidence_record: {
        greeting_response_provided: true,
        appropriate_channel_used: true,
      },
      objective_achieved: true,
    };

    const validation = validateAttemptConsistency(
      contradictoryInput,
      greetStep1.objective
    );
    assertCondition(validation.valid === false, 'Validation must fail on V1 contradiction');
    assertCondition(
      validation.blockingErrors.some((e) => e.ruleCode === 'V1'),
      'Must report blocking error with ruleCode V1'
    );
  });

  // 10. منع التناقض بين القناة الأساسية والقنوات المختارة (Rule V4)
  test('10. منع التناقض بين القناة الأساسية والقنوات المختارة (Rule V4)', () => {
    const invalidChannelInput: AttemptEvaluationInput = {
      observed_behavior: 'تحقق الهدف',
      communication_channels: ['اختيار صورة', 'إشارة'],
      primary_communication_channel: 'كلام', // Not in communication_channels!
      response_independence: 'مستقل',
      support_types: ['بدون دعم إضافي'],
      primary_support_type: 'بدون دعم إضافي',
      child_requests: [],
      sensory_context: ['بيئة هادئة ومناسبة'],
      evidence_record: {
        greeting_response_provided: true,
        appropriate_channel_used: true,
      },
      objective_achieved: true,
    };

    const validation1 = validateAttemptConsistency(
      invalidChannelInput,
      greetStep1.objective
    );
    assertCondition(validation1.valid === false, 'Validation must fail when primary channel is not in array');
    assertCondition(
      validation1.blockingErrors.some((e) => e.ruleCode === 'V4'),
      'Must report blocking error with ruleCode V4'
    );

    const invalidEmptyChannelInput: AttemptEvaluationInput = {
      ...invalidChannelInput,
      communication_channels: [],
      primary_communication_channel: 'إشارة', // Array is empty but primary is active!
    };
    const validation2 = validateAttemptConsistency(
      invalidEmptyChannelInput,
      greetStep1.objective
    );
    assertCondition(validation2.valid === false, 'Validation must fail when array is empty but primary is active');
  });

  // 11. تحقق جميع أدلة الهدف
  test('11. تحقق جميع أدلة الهدف (All required evidence met)', () => {
    const input: AttemptEvaluationInput = {
      observed_behavior: 'تحقق الهدف',
      communication_channels: ['اختيار صورة', 'تفاعل مع زميل'],
      primary_communication_channel: 'تفاعل مع زميل',
      response_independence: 'مستقل',
      support_types: ['بدون دعم إضافي'],
      primary_support_type: 'بدون دعم إضافي',
      child_requests: [],
      sensory_context: ['بيئة هادئة ومناسبة'],
      evidence_record: {
        target_item_identified: true,
        communication_directed_to_peer: true,
        joint_task_completed: true,
        appropriate_channel_used: true,
      },
      objective_achieved: true,
    };

    const ev = evaluateObjectiveEvidence(input, compoundPartStep2.objective);
    assertCondition(ev.allEvidenceMet === true, 'allEvidenceMet must be true');
    assertCondition(ev.hasMissingEvidence === false, 'hasMissingEvidence must be false');
    assertCondition(ev.missingEvidence.length === 0, 'missingEvidence must be empty');
    assertCondition(ev.effectiveObjectiveAchieved === true, 'effectiveObjectiveAchieved must be true');
  });

  // 12. وجود أدلة ناقصة واكتشاف التناقض مع السلوك (Rule V6)
  test('12. وجود أدلة ناقصة واكتشاف التناقض مع السلوك (Missing evidence & V6 discrepancy)', () => {
    const inputClaimingSuccessWithMissingEvidence: AttemptEvaluationInput = {
      observed_behavior: 'تحقق الهدف',
      communication_channels: ['اختيار صورة'],
      primary_communication_channel: 'اختيار صورة',
      response_independence: 'مستقل',
      support_types: ['بدون دعم إضافي'],
      primary_support_type: 'بدون دعم إضافي',
      child_requests: [],
      sensory_context: ['بيئة هادئة ومناسبة'],
      evidence_record: {
        target_item_identified: true,
        appropriate_channel_used: true,
        communication_directed_to_peer: false,
        joint_task_completed: false,
      },
      objective_achieved: true,
    };

    const ev = evaluateObjectiveEvidence(
      inputClaimingSuccessWithMissingEvidence,
      compoundPartStep2.objective
    );
    assertCondition(ev.hasMissingEvidence === true, 'hasMissingEvidence must be true');
    assertCondition(
      ev.missingEvidence.includes('communication_directed_to_peer') &&
        ev.missingEvidence.includes('joint_task_completed'),
      'missingEvidence must list the exact missing keys'
    );
    assertCondition(
      ev.behaviorEvidenceDiscrepancy === 'claimed_achieved_with_missing_evidence',
      'Must detect claimed_achieved_with_missing_evidence discrepancy'
    );
    assertCondition(
      ev.effectiveObjectiveAchieved === false,
      'Must not allow effectiveObjectiveAchieved to be true without teacher override note'
    );

    const validation = validateAttemptConsistency(
      inputClaimingSuccessWithMissingEvidence,
      compoundPartStep2.objective
    );
    assertCondition(validation.valid === false, 'V6 must block unoverridden discrepancy');
    assertCondition(
      validation.blockingErrors.some((e) => e.ruleCode === 'V6'),
      'Must report V6 blocking error'
    );
  });

  // 13. استرجاع التاريخ التعليمي وفق المفتاح المركب
  test('13. استرجاع التاريخ التعليمي وفق المفتاح المركب (Composite key history retrieval)', () => {
    const key1 = buildCompositeObjectiveKey({
      child_id: 'CH-101',
      activity_id: 'classroom_participation',
      variation: 'ألوان',
      step_id: 1,
      objective_id: 'OBJ_PART_COLORS_S1',
    });
    assertCondition(
      key1 === 'CH-101__classroom_participation__ألوان__step_1__OBJ_PART_COLORS_S1',
      `Unexpected composite key: ${key1}`
    );

    const records: HistoryRecordItem[] = [
      {
        turn_id: 'T-1',
        child_id: 'CH-101',
        activity_id: 'classroom_participation',
        variation: 'ألوان',
        step_id: 1,
        objective_id: 'OBJ_PART_COLORS_S1',
        composite_key: key1,
        created_at: '2026-12-06T09:00:00.000Z',
      },
      {
        turn_id: 'T-2',
        child_id: 'CH-101',
        activity_id: 'classroom_participation',
        variation: 'حيوانات مألوفة', // Different variation!
        step_id: 1,
        objective_id: 'OBJ_PART_ANIMALS_S1',
        created_at: '2026-12-06T09:05:00.000Z',
      },
      {
        turn_id: 'T-3',
        child_id: 'CH-101',
        activity_id: 'classroom_participation',
        variation: 'ألوان',
        step_id: 1,
        objective_id: 'OBJ_PART_COLORS_S1',
        composite_key: key1,
        created_at: '2026-12-06T09:10:00.000Z',
      },
    ];

    const history = getObjectiveHistory(records, {
      child_id: 'CH-101',
      activity_id: 'classroom_participation',
      variation: 'ألوان',
      step_id: 1,
      objective_id: 'OBJ_PART_COLORS_S1',
      exclude_turn_id: 'T-3',
    });

    assertCondition(history.length === 1 && history[0].turn_id === 'T-1', 'Must return only matching composite key and exclude T-3');
  });

  // 14. ثبات policy_version عند عدم تغير إعدادات السياسة وتغيرها عند تعديل القواعد
  test('14. ثبات policy_version عند تغير updated_at فقط وتغيرها عند تعديل القواعد', () => {
    const policyA: AdaptivePolicyConfig = {
      ...DEFAULT_ADAPTIVE_POLICY,
      updated_at: '2026-12-06T01:00:00.000Z',
    };
    const policyB: AdaptivePolicyConfig = {
      ...DEFAULT_ADAPTIVE_POLICY,
      updated_at: '2026-12-06T23:59:59.000Z',
    };

    const verA = computePolicyVersion(policyA);
    const verB = computePolicyVersion(policyB);
    assertCondition(
      verA === 'POLICY-v1.0-DEFAULT' && verA === verB,
      `Expected identical POLICY-v1.0-DEFAULT when only updated_at changes, got ${verA} vs ${verB}`
    );

    const modifiedPolicy: AdaptivePolicyConfig = {
      ...DEFAULT_ADAPTIVE_POLICY,
      maxNoResponseAttemptsBeforeDelegate: 3,
    };
    const verMod = computePolicyVersion(modifiedPolicy);
    assertCondition(
      verMod !== verA && verMod.includes('NR3'),
      `Expected policy_version to reflect NR3 change, got ${verMod}`
    );
  });

  // 15. تغطية جميع الخطوات الـ 33 وصحة الصيغ الافتتاحية وتصحيح سيناريو الألوان والحيوانات
  test('15. تغطية جميع الخطوات الـ 33، وجود 3 صيغ افتتاحية لكل خطوة، وتصحيح سيناريو الألوان والحيوانات', () => {
    let variationCount = 0;
    let stepCount = 0;
    const objectiveIds = new Set<string>();

    for (const unit of ACTIVITIES_CURRICULUM) {
      for (const variation of unit.variations) {
        variationCount += 1;
        for (const step of variation.steps) {
          stepCount += 1;
          assertCondition(
            Boolean(step.objective && step.objective.objective_id),
            `Missing objective on ${unit.id} / ${variation.variationId} / step ${step.step_id}`
          );
          objectiveIds.add(step.objective.objective_id);

          for (const level of [1, 2, 3] as const) {
            const prompt = step.initialPromptsByLevel[level];
            assertCondition(
              typeof prompt === 'string' && prompt.trim().length > 0,
              `Missing initialPromptsByLevel[${level}] on ${step.objective.objective_id}`
            );
            const val = validateOutput(prompt);
            assertCondition(
              val.valid === true,
              `Initial prompt failed validateOutput on ${step.objective.objective_id} L${level}: ${val.rejectedReason}`
            );
          }

          const adaptedL1 = getInitialAdaptedPrompt(step, 1, DEFAULT_ADAPTIVE_POLICY);
          assertCondition(
            adaptedL1.promptText === step.initialPromptsByLevel[1],
            'getInitialAdaptedPrompt must select level 1 prompt'
          );
        }
      }
    }

    assertCondition(variationCount === 10, `Expected 10 variations, got ${variationCount}`);
    assertCondition(stepCount === 33, `Expected 33 steps, got ${stepCount}`);
    assertCondition(
      objectiveIds.size === 33,
      `Expected 33 unique objective_ids, got ${objectiveIds.size}`
    );

    // Check Colors variation Step 1 in classroom_participation targets Green color card
    const colorsStep1 = getCurriculumStep('classroom_participation', 'ألوان', 1)!;
    const targetColorCards = colorsStep1.cards.filter((c) => c.isTarget);
    assertCondition(
      targetColorCards.length === 1 && targetColorCards[0].symbol === '🟢',
      'Colors variation Step 1 must target the green color card (🟢)'
    );

    // Check Familiar Animals variation Step 1 in classroom_participation targets Rabbit card
    const animalsStep1 = getCurriculumStep('classroom_participation', 'حيوانات مألوفة', 1)!;
    const targetAnimalCards = animalsStep1.cards.filter((c) => c.isTarget);
    assertCondition(
      targetAnimalCards.length === 1 && targetAnimalCards[0].symbol === '🐰',
      'Familiar Animals variation Step 1 must target the rabbit card (🐰)'
    );
  });

  return { passed, results };
}

// Execute when run directly via `npx tsx src/services/adaptiveEngine.test.ts`
const summary = runPhase1Tests();
for (const line of summary.results) {
  console.log(line);
}
console.log(`\nALL ${summary.passed} PHASE 1 TESTS PASSED SUCCESSFULLY.`);

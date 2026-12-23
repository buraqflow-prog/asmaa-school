import {
  ActivityId,
  AdaptivePolicyConfig,
  AdaptiveRecommendation,
  AdaptiveTraceRecord,
  AttemptEvaluationInput,
  AttemptValidationResult,
  ChildProfile,
  InitiationType,
  InteractionPartner,
  ObservationRecord,
  PromptSource,
  ResponseType,
  StepDefinition,
  SupportLevel,
  TurnRecord,
} from '../types';
import {
  buildCompositeObjectiveKey,
  evaluateAttemptAndRecommend,
  getObjectiveHistory,
  HistoryRecordItem,
} from './adaptiveEngine';
import { db, DualSyncDatabase } from './database';

export interface TeacherLogSubmissionPayload {
  // Legacy TurnRecord & ObservationRecord fields (preserved for backward compatibility)
  response_type: ResponseType;
  initiation_type: InitiationType;
  support_level: SupportLevel;
  interaction_partner: InteractionPartner;
  peer_cooperation: boolean | null;
  note_text: string;
  // v2.2 6-Dimensional + Objective Evidence input
  attemptInput: AttemptEvaluationInput;
}

export interface AdaptiveSubmissionContext {
  sessionId: string;
  turnId: string;
  child: ChildProfile | null;
  activityId: ActivityId;
  variation: string;
  step: StepDefinition;
  displayedPromptText: string;
  promptSource: PromptSource;
  linguisticChangeNote: string | null;
  waitElapsedSec: number;
  selectedCardLabel?: string | null;
  policyConfig?: AdaptivePolicyConfig;
}

export const MISSING_CHILD_ERROR_MESSAGE =
  'يرجى إضافة طفل أو اختيار ملف طفل قبل تسجيل المحاولة';

export function hasValidChildId(
  child: ChildProfile | null | undefined
): child is ChildProfile {
  return Boolean(
    child &&
      typeof child.child_id === 'string' &&
      child.child_id.trim().length > 0
  );
}

export interface AdaptiveSubmissionResult {
  saved: boolean;
  validation: AttemptValidationResult;
  recommendation: AdaptiveRecommendation | null;
  errorMessage?: string;
  trace?: AdaptiveTraceRecord;
  turn?: TurnRecord;
  observation?: ObservationRecord;
  updatedObservations?: ObservationRecord[];
  updatedTurns?: TurnRecord[];
  updatedTraces?: AdaptiveTraceRecord[];
}

export interface PendingRecommendationPreview {
  recommendation: AdaptiveRecommendation;
  trace: AdaptiveTraceRecord;
  objectiveTitle: string;
  childAliasDisplay: string;
}

export function createUniqueRecordId(prefix: string): string {
  const ts = Date.now().toString(36).toUpperCase();
  const rand = Math.random().toString(36).slice(2, 7).toUpperCase();
  return `${prefix}-${ts}-${rand}`;
}

/**
 * Merges `AdaptiveTraceRecord` history with legacy `TurnRecord` history for the same
 * child + objective composite key, strictly deduplicating by `turn_id` so the same
 * attempt is never counted twice.
 */
export function mergeDeduplicatedObjectiveHistory(
  traceHistory: AdaptiveTraceRecord[],
  legacyTurnHistory: TurnRecord[],
  excludeTurnId?: string
): HistoryRecordItem[] {
  const byTurnId = new Map<string, HistoryRecordItem>();

  for (const turn of legacyTurnHistory) {
    if (excludeTurnId && turn.turn_id === excludeTurnId) continue;
    byTurnId.set(turn.turn_id, turn);
  }

  // AdaptiveTraceRecord takes precedence over TurnRecord for the same turn_id
  for (const trace of traceHistory) {
    if (excludeTurnId && trace.turn_id === excludeTurnId) continue;
    byTurnId.set(trace.turn_id, trace);
  }

  return Array.from(byTurnId.values()).sort(
    (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
  );
}

/**
 * Phase 3-A/3-C Pipeline:
 * 1. Uses session-frozen `context.policyConfig` if provided; otherwise falls back to `db.getPolicyConfig()`
 * 2. Retrieves previous child+objective history via `db.getAdaptiveTracesByObjective()` and `db.getTurns()`
 *    (deduplicated by `turn_id`)
 * 3. Evaluates consistency (V1..V6) and generates a deterministic `AdaptiveRecommendation`
 *    via `evaluateAttemptAndRecommend()` without calling Gemini
 * 4. If `validation.valid === false`, aborts persistence cleanly so the modal remains open
 * 5. Otherwise persists `TurnRecord`, `ObservationRecord`, and `AdaptiveTraceRecord` (with
 *    `teacher_decision: 'pending'`, `applied_ui_supports: []`, `applied_linguistic_strategy: null`,
 *    `next_turn_outcome: 'pending'`), linking `parent_turn_id` ONLY to an actual prior
 *    `AdaptiveTraceRecord` for the same objective.
 */
export async function processTeacherAttemptSubmission(
  submission: TeacherLogSubmissionPayload,
  context: AdaptiveSubmissionContext,
  database: DualSyncDatabase = db
): Promise<AdaptiveSubmissionResult> {
  // Data integrity guard: never synthesize a default/fallback child profile
  if (!hasValidChildId(context.child)) {
    return {
      saved: false,
      errorMessage: MISSING_CHILD_ERROR_MESSAGE,
      validation: {
        valid: false,
        blockingErrors: [],
        warnings: [],
        requiresTeacherOverrideNote: false,
      },
      recommendation: null,
    };
  }

  const child = context.child;
  const childId = child.child_id.trim();
  const childAliasDisplay = `${child.avatar_symbol} ${child.alias}`;

  const policyConfig: AdaptivePolicyConfig = context.policyConfig
    ? { ...context.policyConfig }
    : database.getPolicyConfig();
  const objectiveDef = context.step.objective;

  const childForEngine = {
    child_id: childId,
    language_level: child.language_level,
    communication_mode: child.communication_mode,
    wait_time: child.wait_time,
    preferences: child.preferences,
  };

  // Retrieve adaptive traces for this child + objective
  const priorTraces = await database.getAdaptiveTracesByObjective(
    {
      child_id: childId,
      activity_id: context.activityId,
      variation: context.variation,
      step_id: context.step.step_id,
      objective_id: objectiveDef.objective_id,
      exclude_turn_id: context.turnId,
    },
    10
  );

  // Retrieve legacy TurnRecords for this objective (if any), deduplicated by turn_id
  const allTurns = await database.getTurns();
  const priorLegacyTurns = getObjectiveHistory(
    allTurns,
    {
      child_id: childId,
      activity_id: context.activityId,
      variation: context.variation,
      step_id: context.step.step_id,
      objective_id: objectiveDef.objective_id,
      exclude_turn_id: context.turnId,
    },
    10
  );

  const mergedPreviousHistory = mergeDeduplicatedObjectiveHistory(
    priorTraces,
    priorLegacyTurns,
    context.turnId
  );

  const recommendation = evaluateAttemptAndRecommend({
    attemptInput: submission.attemptInput,
    objectiveDef,
    child: childForEngine,
    previousHistory: mergedPreviousHistory,
    currentTurnId: context.turnId,
    policyConfig,
  });

  // Abort persistence if there are any blocking consistency errors (V1..V6)
  if (!recommendation.validation.valid) {
    return {
      saved: false,
      validation: recommendation.validation,
      recommendation,
    };
  }

  const nowIso = new Date().toISOString();
  const observationId = createUniqueRecordId('OBS');
  const traceId = createUniqueRecordId('TRC');
  const compositeKey = buildCompositeObjectiveKey({
    child_id: childId,
    activity_id: context.activityId,
    variation: context.variation,
    step_id: context.step.step_id,
    objective_id: objectiveDef.objective_id,
  });

  // Link parent_turn_id ONLY if an actual prior AdaptiveTraceRecord exists for the same objective
  const latestActualPriorTrace = priorTraces.find(
    (t) => t.turn_id !== context.turnId
  );
  const parentTurnId = latestActualPriorTrace
    ? latestActualPriorTrace.turn_id
    : null;

  const waitElapsed =
    typeof submission.attemptInput.wait_elapsed_sec === 'number'
      ? submission.attemptInput.wait_elapsed_sec
      : context.waitElapsedSec;

  const effectiveAchieved =
    recommendation.evidenceEvaluation.effectiveObjectiveAchieved;

  const newTurn: TurnRecord = {
    turn_id: context.turnId,
    session_id: context.sessionId,
    child_id: childId,
    child_alias: childAliasDisplay,
    activity_id: context.activityId,
    variation: context.variation,
    step_id: context.step.step_id,
    prompt_text: context.displayedPromptText,
    prompt_source: context.promptSource,
    response_type: submission.response_type,
    initiation_type: submission.initiation_type,
    support_level: submission.support_level,
    interaction_partner: submission.interaction_partner,
    peer_cooperation: submission.peer_cooperation,
    selected_card_label: context.selectedCardLabel ?? null,
    wait_elapsed_sec: waitElapsed,
    recorded_by: 'teacher',
    created_at: nowIso,
    // v2.2 adaptive extensions
    objective_id: objectiveDef.objective_id,
    composite_key: compositeKey,
    observed_behavior: submission.attemptInput.observed_behavior,
    communication_channels: submission.attemptInput.communication_channels,
    primary_communication_channel:
      submission.attemptInput.primary_communication_channel,
    response_independence: submission.attemptInput.response_independence,
    support_types: submission.attemptInput.support_types,
    primary_support_type: submission.attemptInput.primary_support_type,
    child_requests: submission.attemptInput.child_requests,
    sensory_context: submission.attemptInput.sensory_context,
    evidence_record: submission.attemptInput.evidence_record,
    objective_achieved: effectiveAchieved,
    parent_turn_id: parentTurnId,
    policy_version: policyConfig.policy_version,
  };

  const newObs: ObservationRecord = {
    observation_id: observationId,
    session_id: context.sessionId,
    turn_id: context.turnId,
    child_id: childId,
    child_alias: childAliasDisplay,
    activity_id: context.activityId,
    step_id: context.step.step_id,
    response_type: submission.response_type,
    initiation_type: submission.initiation_type,
    support_level: submission.support_level,
    interaction_partner: submission.interaction_partner,
    peer_cooperation: submission.peer_cooperation,
    note_text: submission.note_text,
    source: 'teacher',
    recorded_by: 'teacher',
    edit_history: [],
    created_at: nowIso,
    updated_at: nowIso,
    // v2.2 adaptive extensions
    variation: context.variation,
    objective_id: objectiveDef.objective_id,
    observed_behavior: submission.attemptInput.observed_behavior,
    communication_channels: submission.attemptInput.communication_channels,
    primary_communication_channel:
      submission.attemptInput.primary_communication_channel,
    response_independence: submission.attemptInput.response_independence,
    support_types: submission.attemptInput.support_types,
    primary_support_type: submission.attemptInput.primary_support_type,
    child_requests: submission.attemptInput.child_requests,
    sensory_context: submission.attemptInput.sensory_context,
    evidence_record: submission.attemptInput.evidence_record,
    objective_achieved: effectiveAchieved,
    teacher_overrode_achievement: Boolean(
      submission.attemptInput.teacher_overrode_achievement
    ),
  };

  const newTrace: AdaptiveTraceRecord = {
    trace_id: traceId,
    turn_id: context.turnId,
    observation_id: observationId,
    session_id: context.sessionId,
    child_id: childId,
    child_alias: childAliasDisplay,
    activity_id: context.activityId,
    variation: context.variation,
    step_id: context.step.step_id,
    objective_id: objectiveDef.objective_id,
    composite_key: compositeKey,
    policy_version: policyConfig.policy_version,
    policy_snapshot: policyConfig,
    observed_behavior: submission.attemptInput.observed_behavior,
    communication_channels: submission.attemptInput.communication_channels,
    primary_communication_channel:
      submission.attemptInput.primary_communication_channel,
    response_independence: submission.attemptInput.response_independence,
    support_types: submission.attemptInput.support_types,
    primary_support_type: submission.attemptInput.primary_support_type,
    child_requests: submission.attemptInput.child_requests,
    sensory_context: submission.attemptInput.sensory_context,
    evidence_record: submission.attemptInput.evidence_record,
    suggested_objective_achieved:
      recommendation.evidenceEvaluation.suggestedObjectiveAchieved,
    objective_achieved: effectiveAchieved,
    teacher_overrode_achievement: Boolean(
      submission.attemptInput.teacher_overrode_achievement
    ),
    triggered_rule_id: recommendation.primaryRuleId,
    secondary_rule_ids: recommendation.secondaryRuleIds,
    recommended_ui_supports: recommendation.recommendedUiSupports,
    recommended_linguistic_strategy: recommendation.recommendedLinguisticStrategy,
    rule_based_reason: recommendation.ruleBasedReason,
    teacher_decision: 'pending',
    applied_ui_supports: [],
    applied_linguistic_strategy: null,
    displayed_prompt_text: context.displayedPromptText,
    prompt_source: context.promptSource,
    linguistic_change_note: context.linguisticChangeNote,
    parent_turn_id: parentTurnId,
    next_turn_outcome: 'pending',
    wait_elapsed_sec: waitElapsed,
    reference_wait_time_sec: child.wait_time,
    created_at: nowIso,
    updated_at: nowIso,
  };

  // Persist in exact order: TurnRecord -> ObservationRecord -> AdaptiveTraceRecord
  await database.insertTurn(newTurn);
  const updatedObservations = await database.insertObservation(newObs);
  const updatedTraces = await database.insertAdaptiveTrace(newTrace);
  const updatedTurns = await database.getTurns();

  await database.logSystemEvent({
    session_id: context.sessionId,
    activity_id: context.activityId,
    step_id: context.step.step_id,
    event_type: 'ADAPTIVE_RECOMMENDATION',
    model_status: 'system_state',
    details: `توصية محرك التكيف للطفل (${childAliasDisplay}) — القاعدة: ${recommendation.primaryRuleId} — حالة القرار: pending`,
  });

  return {
    saved: true,
    validation: recommendation.validation,
    recommendation,
    trace: newTrace,
    turn: newTurn,
    observation: newObs,
    updatedObservations,
    updatedTurns,
    updatedTraces,
  };
}

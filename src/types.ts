export type ActivityId = 'greeting' | 'turn_taking' | 'classroom_participation';

export type LanguageLevel = 1 | 2 | 3;

export type SystemState = 'IDLE' | 'PRESENTING' | 'WAITING' | 'PAUSED' | 'COMPLETED';

export type PromptSource =
  | 'static'
  | 'gemini_generated_rule_checked'
  | 'gemini_verified'
  | 'fallback_safe';

export type ResponseType =
  | 'كلام'
  | 'اختيار صورة'
  | 'إشارة'
  | 'تفاعل مع زميل'
  | 'صمت / انتظار هادئ';

export type InitiationType =
  | 'مبادرة ذاتية'
  | 'استجابة بعد التعليمة'
  | 'استجابة بعد تلميح';

export type SupportLevel =
  | 'مستقل'
  | 'إعادة'
  | 'تبسيط'
  | 'خياران بصريان'
  | 'تلميح بصري'
  | 'مساعدة بشرية';

export type InteractionPartner =
  | 'أسماء'
  | 'المعلم'
  | 'زميل فعلي'
  | 'المجموعة';

// ==================== V2.2 ADAPTIVE ENGINE 6-DIMENSIONAL MODEL ====================

/**
 * Dimension 1: Observed child behavior/response toward the pedagogical task
 */
export type ObservedBehavior =
  | 'تحقق الهدف'
  | 'محاولة جزئية'
  | 'عدم ظهور استجابة'
  | 'تكرار اللفظ (مصاداة)'
  | 'رفض النشاط';

/**
 * Dimension 2a: Active communication channels used by the child
 * (Separated from inactive/quiet waiting state per v2.2 specification)
 */
export type ActiveCommunicationChannel =
  | 'كلام'
  | 'اختيار صورة'
  | 'إشارة'
  | 'تفاعل مع زميل';

/**
 * Dimension 2b: Primary communication channel (either one of the selected active channels,
 * or 'بدون قناة تواصل نشطة' when communication_channels is empty)
 */
export type PrimaryCommunicationChannel =
  | ActiveCommunicationChannel
  | 'بدون قناة تواصل نشطة';

/**
 * Dimension 3: Independence of the child's response (separated from teacher support type)
 */
export type ResponseIndependence =
  | 'مستقل'
  | 'بمساعدة'
  | 'لم تُلاحظ استجابة';

/**
 * Dimension 4: Type of pedagogical/sensory/human support actually provided
 */
export type ActiveSupportType =
  | 'إعادة التعليمات'
  | 'تبسيط لغوي'
  | 'تلميح بصري'
  | 'مساعدة بشرية';

export type SupportType = 'بدون دعم إضافي' | ActiveSupportType;

/**
 * Dimension 5: Direct requests initiated by the child
 */
export type ChildRequestType =
  | 'طلب إعادة التعليمات'
  | 'طلب المساعدة'
  | 'طلب الاستراحة';

/**
 * Dimension 6: Sensory & environmental context observed by the teacher
 */
export type SensoryContextType =
  | 'بيئة هادئة ومناسبة'
  | 'انزعاج من الصوت'
  | 'تشتت بصري من البطاقات'
  | 'إجهاد / حاجة للحركة';

// ==================== V2.2 OBJECTIVE VERIFICATION & EVIDENCE MODEL ====================

export type ObjectiveEvidenceKey =
  | 'greeting_response_provided'
  | 'target_item_identified'
  | 'waited_for_defined_period'
  | 'communication_directed_to_peer'
  | 'joint_task_completed'
  | 'closing_routine_acknowledged'
  | 'appropriate_channel_used';

export interface ObjectiveEvidenceRecord {
  greeting_response_provided?: boolean | null;
  target_item_identified?: boolean | null;
  waited_for_defined_period?: boolean | null;
  communication_directed_to_peer?: boolean | null;
  joint_task_completed?: boolean | null;
  closing_routine_acknowledged?: boolean | null;
  appropriate_channel_used: boolean;
}

export type ObjectiveType = 'simple' | 'compound_cooperative' | 'closing';

export interface StepObjectiveDefinition {
  objective_id: string;
  objective_title: string;
  objective_type: ObjectiveType;
  target_card_ids: string[];
  accepted_channels: ActiveCommunicationChannel[];
  accepts_quiet_waiting?: boolean;
  required_evidence: ObjectiveEvidenceKey[];
  verification_rubric_ar: string;
}

// ==================== V2.2 ADAPTIVE POLICY & RECOMMENDATIONS ====================

export type LinguisticStrategyId =
  | 'core_reduction'
  | 'binary_choice_phrasing'
  | 'linguistic_modeling'
  | 'rhythmic_cloze';

export type UiSensorySupportId =
  | 'visual_target_highlight'
  | 'two_card_reduction'
  | 'motor_gesture_guidance'
  | 'audio_sensory_adjustment'
  | 'calm_break_pause';

export type AdaptiveStepAction =
  | 'stay_and_retry'
  | 'advance_or_rotate'
  | 'prompt_fading_retry_or_advance'
  | 'pause_or_skip_turn';

export type AdaptiveRuleId =
  | 'R0_INITIAL_LEVEL_MATCH'
  | 'R1_BREAK_OR_REFUSAL'
  | 'R2_SENSORY_AUDIO'
  | 'R2_SENSORY_VISUAL'
  | 'R3_OBJECTIVE_ACHIEVED'
  | 'R4_PROMPT_FADING'
  | 'R5_PARTIAL_OR_MISSING_EVIDENCE'
  | 'R5_BEHAVIORAL_REFINEMENT'
  | 'R6_REPEAT_SPEECH'
  | 'R7_NO_RESPONSE_SCAFFOLD'
  | 'R8_DELEGATE_HUMAN_HELP';

export interface AdaptivePolicyConfig {
  policy_version: string;
  updated_at: string;
  autoMatchInitialPromptToLanguageLevel: boolean;
  maxNoResponseAttemptsBeforeDelegate: number;
  enablePromptFadingAfterHumanHelp: boolean;
  defaultLinguisticStrategyForRepeatSpeech: LinguisticStrategyId;
  allowRhythmicClozeForNonVerbal: boolean;
  recommendTwoCardReductionOnVisualDistraction: boolean;
  recommendAudioSlowdownOnSoundSensitivity: boolean;
  recommendedSlowPlaybackRate: number;
}

export type ConsistencyRuleCode = 'V1' | 'V2' | 'V3' | 'V4' | 'V5' | 'V6';

export interface AttemptValidationIssue {
  ruleCode: ConsistencyRuleCode;
  severity: 'error' | 'warning';
  messageAr: string;
  field?: string;
}

export interface AttemptValidationResult {
  valid: boolean;
  blockingErrors: AttemptValidationIssue[];
  warnings: AttemptValidationIssue[];
  requiresTeacherOverrideNote: boolean;
}

export type BehaviorEvidenceDiscrepancy =
  | 'none'
  | 'claimed_achieved_with_missing_evidence'
  | 'all_evidence_met_but_behavior_not_achieved';

export interface ObjectiveEvidenceEvaluationResult {
  metEvidence: ObjectiveEvidenceKey[];
  missingEvidence: ObjectiveEvidenceKey[];
  hasMissingEvidence: boolean;
  hasSomeMetEvidence: boolean;
  allEvidenceMet: boolean;
  noEvidenceMet: boolean;
  suggestedObjectiveAchieved: boolean;
  effectiveObjectiveAchieved: boolean;
  behaviorEvidenceDiscrepancy: BehaviorEvidenceDiscrepancy;
}

export interface AttemptEvaluationInput {
  observed_behavior: ObservedBehavior;
  communication_channels: ActiveCommunicationChannel[];
  primary_communication_channel: PrimaryCommunicationChannel;
  response_independence: ResponseIndependence;
  support_types: SupportType[];
  primary_support_type: SupportType;
  child_requests: ChildRequestType[];
  sensory_context: SensoryContextType[];
  evidence_record: ObjectiveEvidenceRecord;
  objective_achieved?: boolean;
  teacher_overrode_achievement?: boolean;
  note_text?: string;
  wait_elapsed_sec?: number;
}

export interface AdaptiveRecommendation {
  primaryRuleId: AdaptiveRuleId;
  secondaryRuleIds: AdaptiveRuleId[];
  triggeredRuleIds: AdaptiveRuleId[];
  recommendedUiSupports: UiSensorySupportId[];
  recommendedLinguisticStrategy: LinguisticStrategyId | null;
  canInvokeGemini: boolean;
  stepAction: AdaptiveStepAction;
  ruleBasedReason: string;
  evidenceEvaluation: ObjectiveEvidenceEvaluationResult;
  validation: AttemptValidationResult;
  policy_version: string;
  consecutiveNoResponseCount: number;
}

export type NextTurnOutcome =
  | 'pending'
  | 'improved_achieved'
  | 'partial_progress'
  | 'no_change'
  | 'paused_or_skipped';

export interface AdaptiveTraceRecord {
  trace_id: string;
  turn_id: string;
  observation_id: string;
  session_id: string;
  child_id: string;
  child_alias: string;
  activity_id: ActivityId;
  variation: string;
  step_id: number;
  objective_id: string;
  composite_key: string;
  policy_version: string;
  policy_snapshot: AdaptivePolicyConfig;
  observed_behavior: ObservedBehavior;
  communication_channels: ActiveCommunicationChannel[];
  primary_communication_channel: PrimaryCommunicationChannel;
  response_independence: ResponseIndependence;
  support_types: SupportType[];
  primary_support_type: SupportType;
  child_requests: ChildRequestType[];
  sensory_context: SensoryContextType[];
  evidence_record: ObjectiveEvidenceRecord;
  suggested_objective_achieved: boolean;
  objective_achieved: boolean;
  teacher_overrode_achievement: boolean;
  triggered_rule_id: AdaptiveRuleId;
  secondary_rule_ids?: AdaptiveRuleId[];
  recommended_ui_supports: UiSensorySupportId[];
  recommended_linguistic_strategy: LinguisticStrategyId | null;
  rule_based_reason: string;
  teacher_decision: 'pending' | 'accepted' | 'modified' | 'skipped';
  applied_ui_supports: UiSensorySupportId[];
  applied_linguistic_strategy: LinguisticStrategyId | null;
  displayed_prompt_text: string;
  prompt_source: PromptSource;
  linguistic_change_note: string | null;
  parent_turn_id: string | null;
  next_turn_outcome: NextTurnOutcome;
  wait_elapsed_sec: number;
  reference_wait_time_sec: number;
  created_at: string;
  updated_at: string;
}

export interface AdaptiveTraceFilter {
  trace_id?: string;
  child_id?: string;
  activity_id?: ActivityId;
  variation?: string;
  step_id?: number;
  objective_id?: string;
  composite_key?: string;
  session_id?: string;
  turn_id?: string;
  parent_turn_id?: string;
}

export type SyncTableName =
  | 'children'
  | 'sessions'
  | 'turns'
  | 'observations'
  | 'system_events'
  | 'adaptive_traces';

export type SyncErrorCategory =
  | 'network_offline'
  | 'missing_table'
  | 'missing_column'
  | 'schema_or_data_error';

export type SyncQueueStatus =
  | 'pending_retry'
  | 'blocked_missing_table'
  | 'blocked_missing_column'
  | 'blocked_schema_or_data';

export interface SyncQueueItem {
  id: string;
  table: SyncTableName;
  action: 'upsert' | 'delete';
  payload: Record<string, unknown>;
  primaryKey?: string;
  recordId?: string;
  timestamp: string;
  retryCount: number;
  status: SyncQueueStatus;
  lastErrorCategory?: SyncErrorCategory | null;
  lastErrorCode?: string | null;
  lastErrorMessage?: string | null;
  lastAttemptAt?: string | null;
}

// ==================== CHILD, CURRICULUM & STORAGE ENTITIES ====================

export interface ChildPreferences {
  sensory_notes: string;
  calm_reinforcer: string;
  avoid_triggers: string;
  preferred_modality?: string;
}

export interface ChildProfile {
  child_id: string;
  alias: string; // Symbol + pseudonym only (e.g. "نجم 1" - no real names)
  avatar_symbol: string;
  age_band: '6-8' | '9-10' | '11-12';
  communication_mode: 'لفظي' | 'بصري / بطاقات' | 'إشارة + لفظي محدود' | 'متنوع';
  language_level: LanguageLevel;
  wait_time: number; // Reference wait time in seconds (e.g. 8, 10, 12, 15)
  preferences: ChildPreferences;
  created_at: string;
}

export interface VisualCard {
  id: string;
  label: string;
  symbol: string;
  category: string;
  spokenText: string;
  isTarget?: boolean;
}

export interface StepDefinition {
  step_id: number;
  title: string;
  defaultPrompt: string;
  initialPromptsByLevel: Record<LanguageLevel, string>;
  objective: StepObjectiveDefinition;
  instructionNote: string;
  mainSymbol: string;
  cards: VisualCard[];
  SimplifiedFallbacks: Record<LanguageLevel, string[]>;
  requiresPeerCooperationCheck?: boolean;
  isClosingStep?: boolean;
}

export interface VariationContent {
  variationId: string;
  label: string;
  description: string;
  steps: StepDefinition[];
}

export interface ActivityDefinition {
  id: ActivityId;
  unitNumber: number;
  title: string;
  subtitle: string;
  iconSymbol: string;
  description: string;
  variations: VariationContent[];
}

export interface SessionRecord {
  session_id: string;
  activity_id: ActivityId;
  variation: string;
  participating_children: string[]; // ordered array of child_ids
  status: 'active' | 'paused' | 'completed';
  started_at: string;
  ended_at?: string | null;
  policy_version?: string;
  policy_snapshot?: AdaptivePolicyConfig;
}

export interface TurnRecord {
  turn_id: string;
  session_id: string;
  child_id: string;
  child_alias: string;
  activity_id: ActivityId;
  variation: string;
  step_id: number;
  prompt_text: string;
  prompt_source: PromptSource;
  response_type: ResponseType;
  initiation_type: InitiationType;
  support_level: SupportLevel;
  interaction_partner: InteractionPartner;
  peer_cooperation: boolean | null;
  selected_card_label?: string | null;
  wait_elapsed_sec: number;
  recorded_by: 'teacher';
  created_at: string;
  // Optional v2.2 adaptive extensions for backward compatibility
  objective_id?: string;
  composite_key?: string;
  observed_behavior?: ObservedBehavior;
  communication_channels?: ActiveCommunicationChannel[];
  primary_communication_channel?: PrimaryCommunicationChannel;
  response_independence?: ResponseIndependence;
  support_types?: SupportType[];
  primary_support_type?: SupportType;
  child_requests?: ChildRequestType[];
  sensory_context?: SensoryContextType[];
  evidence_record?: ObjectiveEvidenceRecord;
  objective_achieved?: boolean;
  parent_turn_id?: string | null;
  policy_version?: string;
}

export interface ObservationEditEntry {
  previous_text: string;
  edited_at: string;
  previous_response_type?: ResponseType;
  previous_support_level?: SupportLevel;
}

export interface ObservationRecord {
  observation_id: string;
  session_id: string;
  turn_id: string;
  child_id: string;
  child_alias: string;
  activity_id: ActivityId;
  step_id: number;
  response_type: ResponseType;
  initiation_type: InitiationType;
  support_level: SupportLevel;
  interaction_partner: InteractionPartner;
  peer_cooperation?: boolean | null;
  note_text: string;
  source: 'teacher';
  recorded_by: 'teacher';
  edit_history: ObservationEditEntry[];
  created_at: string;
  updated_at: string;
  // Optional v2.2 adaptive extensions for backward compatibility
  variation?: string;
  objective_id?: string;
  observed_behavior?: ObservedBehavior;
  communication_channels?: ActiveCommunicationChannel[];
  primary_communication_channel?: PrimaryCommunicationChannel;
  response_independence?: ResponseIndependence;
  support_types?: SupportType[];
  primary_support_type?: SupportType;
  child_requests?: ChildRequestType[];
  sensory_context?: SensoryContextType[];
  evidence_record?: ObjectiveEvidenceRecord;
  objective_achieved?: boolean;
  teacher_overrode_achievement?: boolean;
}

export interface SystemEventRecord {
  event_id: string;
  session_id: string;
  activity_id: ActivityId;
  step_id: number;
  event_type:
    | 'SESSION_START'
    | 'SESSION_END'
    | 'STEP_CHANGE'
    | 'TURN_ROTATE'
    | 'TURN_SKIP'
    | 'PROMPT_REPEAT'
    | 'PROMPT_SIMPLIFY'
    | 'VISUAL_HINT'
    | 'HUMAN_HELP'
    | 'EMERGENCY_STOP'
    | 'SAFETY_FILTER_TEST'
    | 'CARD_CLICKED'
    | 'ADAPTIVE_RECOMMENDATION'
    | 'TEACHER_DECISION';
  model_status:
    | 'static_used'
    | 'gemini_generated_rule_checked'
    | 'gemini_verified'
    | 'fallback_used'
    | 'rejected_by_filter'
    | 'system_state';
  details: string;
  source: 'system';
  created_at: string;
}

export interface ValidationResult {
  valid: boolean;
  cleanedText: string;
  wordCount: number;
  sentenceCount: number;
  rejectedReason?: string;
  matchedForbiddenWords: string[];
}

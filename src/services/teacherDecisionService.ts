import { ACTIVITIES_CURRICULUM } from '../data/curriculum';
import {
  AdaptiveTraceRecord,
  ChildProfile,
  LinguisticStrategyId,
  SystemEventRecord,
  UiSensorySupportId,
} from '../types';
import {
  LINGUISTIC_STRATEGY_LABELS_AR,
  UI_SUPPORT_LABELS_AR,
} from './adaptiveEngine';
import { DualSyncDatabase, db } from './database';

export type TeacherDecisionAction = 'accepted' | 'modified' | 'skipped';

export const UI_SUPPORT_IDS: readonly UiSensorySupportId[] = [
  'visual_target_highlight',
  'two_card_reduction',
  'motor_gesture_guidance',
  'audio_sensory_adjustment',
  'calm_break_pause',
];

export const LINGUISTIC_STRATEGY_IDS: readonly LinguisticStrategyId[] = [
  'core_reduction',
  'binary_choice_phrasing',
  'linguistic_modeling',
  'rhythmic_cloze',
];

export const TEACHER_DECISION_LABELS_AR: Record<
  AdaptiveTraceRecord['teacher_decision'],
  string
> = {
  pending: 'قيد الانتظار',
  accepted: 'مقبولة',
  modified: 'معدلة',
  skipped: 'متخطاة',
};

export const TEACHER_DECISION_BANNER_AR =
  'محرك التكيف يقدم توصية فقط، والمعلمة هي صاحبة القرار النهائي.';

export const R1_PAUSE_NOTICE_AR =
  'تم رصد طلب استراحة أو رفض للنشاط أو إجهاد حسي. يُوصى بالتوقف المؤقت واحترام الرفض ومنح الطفل المعزز الهادئ، دون إجباره على الاستمرار ودون استدعاء Gemini أو متابعة النشاط تلقائياً.';

export const MISSING_TRACE_ERROR_MESSAGE =
  'تعذر العثور على سجل التتبع المطلوب. لم يتم تسجيل أي قرار، ولم يُعدّل أي سجل.';

export const ALREADY_DECIDED_ERROR_MESSAGE =
  'تم توثيق قرار المعلمة لهذا السجل مسبقاً. لا يُسمح بتسجيل قرار ثانٍ لسجل لم يعد قيد الانتظار (pending).';

export const DUPLICATE_IN_FLIGHT_ERROR_MESSAGE =
  'جاري حفظ قرار المعلمة لهذا السجل حالياً. يُرجى الانتظار لحظة وعدم الضغط أكثر من مرة.';

export const UPDATE_FAILED_ERROR_MESSAGE =
  'تعذر حفظ قرار المعلمة في قاعدة البيانات. بقي السجل معلقاً للمراجعة، ولم يُسجّل حدث TEACHER_DECISION.';

export const INVALID_SUPPORT_ERROR_MESSAGE =
  'أحد خيارات الدعم الحسي المختارة غير معتمد في النظام.';

export const INVALID_STRATEGY_ERROR_MESSAGE =
  'الاستراتيجية اللغوية المختارة غير معتمدة في النظام.';

export const R1_SKIP_SAFETY_NOTICE_AR =
  'تنبيه: تخطي توثيق توصية الاستراحة لا يعني تجاهل طلب الاستراحة أو السماح بإجبار الطفل على مواصلة النشاط. تبقى سلامة الطفل واحترام رفضه أولوية قصوى.';

export const R1_MISSING_BREAK_PAUSE_MESSAGE =
  'لا يمكن حفظ القرار على قاعدة R1_BREAK_OR_REFUSAL بدون الاحتفاظ بدعم «وقفة استراحة وتهدئة مع المعزز الهادئ» (calm_break_pause).';

export const R1_STRATEGY_FORBIDDEN_MESSAGE =
  'لا يُسمح باعتماد أي استراتيجية لغوية غير null عند تفعيل قاعدة R1_BREAK_OR_REFUSAL؛ هذه الحالة تستوجب التوقف المؤقت واحترام رفض الطفل دون توليد تعليمات جديدة.';

export const R1_EXTRA_SUPPORT_FORBIDDEN_MESSAGE =
  'عند تعديل توصية R1_BREAK_OR_REFUSAL لا يُسمح بإضافة أي دعم غير موجود أصلاً في التوصية الأصلية لهذا السجل.';

export const R1_ACCEPT_INVALID_DATA_MESSAGE =
  'بيانات توصية R1_BREAK_OR_REFUSAL غير متسقة (يجب أن تتضمن calm_break_pause وأن تكون الاستراتيجية اللغوية null). تم رفض قبول القرار لحماية سلامة الطفل.';

export const RHYTHMIC_CLOZE_POLICY_BLOCKED_MESSAGE =
  'لا يمكن اعتماد استراتيجية الإكمال اللفظي الموجه (rhythmic_cloze) لهذا الطفل لأن نمط تواصله «بصري / بطاقات» والسياسة المعتمدة (allowRhythmicClozeForNonVerbal) تمنعها.';

export const RHYTHMIC_CLOZE_UNKNOWN_MODE_MESSAGE =
  'لا يمكن اعتماد استراتيجية الإكمال اللفظي الموجه (rhythmic_cloze) لأن نمط تواصل الطفل غير معروف أو تعذر العثور على ملفه؛ لا يُفترض أن الطفل لفظي عند غياب البيانات.';

export const NON_VERBAL_COMMUNICATION_MODE: ChildProfile['communication_mode'] =
  'بصري / بطاقات';

export const OFFICIAL_COMMUNICATION_MODES: readonly ChildProfile['communication_mode'][] =
  ['لفظي', 'بصري / بطاقات', 'إشارة + لفظي محدود', 'متنوع'];

const OFFICIAL_COMMUNICATION_MODE_SET = new Set<string>(
  OFFICIAL_COMMUNICATION_MODES
);

export interface ResolvedTraceCurriculumLabels {
  activityTitle: string;
  variationLabel: string;
  stepTitle: string;
  objectiveLabel: string;
  matchedCurriculum: boolean;
}

export interface RhythmicClozePolicyCheck {
  allowed: boolean;
  reason:
    | 'unknown_mode'
    | 'policy_disallowed'
    | 'policy_allowed'
    | 'known_mode_allowed';
  noteAr: string | null;
}

export interface TeacherDecisionEventDetails {
  trace_id: string;
  child_id: string;
  teacher_decision: TeacherDecisionAction;
  teacher_decision_label_ar: string;
  triggered_rule_id: AdaptiveTraceRecord['triggered_rule_id'];
  recommended_ui_supports: UiSensorySupportId[];
  recommended_linguistic_strategy: LinguisticStrategyId | null;
  applied_ui_supports: UiSensorySupportId[];
  applied_linguistic_strategy: LinguisticStrategyId | null;
  teacher_note: string | null;
}

export interface SubmitTeacherDecisionInput {
  trace_id: string;
  decision: TeacherDecisionAction;
  appliedUiSupports?: UiSensorySupportId[];
  appliedLinguisticStrategy?: LinguisticStrategyId | null;
  teacherNote?: string;
  childCommunicationMode?: ChildProfile['communication_mode'] | null;
}

export type TeacherDecisionErrorCode =
  | 'TRACE_NOT_FOUND'
  | 'ALREADY_DECIDED'
  | 'DUPLICATE_IN_FLIGHT'
  | 'INVALID_SUPPORT'
  | 'INVALID_STRATEGY'
  | 'R1_SAFETY_VIOLATION'
  | 'UNKNOWN_COMMUNICATION_MODE'
  | 'POLICY_DISALLOWED_STRATEGY'
  | 'UPDATE_FAILED';

export interface TeacherDecisionResult {
  ok: boolean;
  errorCode?: TeacherDecisionErrorCode;
  errorMessage?: string;
  updatedTrace?: AdaptiveTraceRecord;
  pendingTraces?: AdaptiveTraceRecord[];
  updatedEvents?: SystemEventRecord[];
  decisionEventDetails?: TeacherDecisionEventDetails;
  eventLogError?: string;
}

const VALID_SUPPORT_SET = new Set<string>(UI_SUPPORT_IDS);
const VALID_STRATEGY_SET = new Set<string>(LINGUISTIC_STRATEGY_IDS);

// Active in-flight lock keyed by trace_id to prevent double-clicks / concurrent submissions.
const inFlightTraceIds = new Set<string>();

export function isTraceDecisionInFlight(traceId: string): boolean {
  return inFlightTraceIds.has(traceId);
}

/**
 * Resolves human-readable activity, variation, step, and objective labels strictly from
 * `ACTIVITIES_CURRICULUM` using exact `activity_id`, `variation`, and `step_id` matching.
 * Never fabricates titles and never falls back to another variation or step.
 */
export function resolveTraceCurriculumLabels(
  trace: Pick<
    AdaptiveTraceRecord,
    'activity_id' | 'variation' | 'step_id' | 'objective_id'
  >
): ResolvedTraceCurriculumLabels {
  const activity = ACTIVITIES_CURRICULUM.find((a) => a.id === trace.activity_id);
  const variation = activity?.variations.find(
    (v) => v.variationId === trace.variation
  );
  const step = variation?.steps.find((s) => s.step_id === trace.step_id);

  return {
    activityTitle: activity ? activity.title : trace.activity_id,
    variationLabel: variation ? variation.label : trace.variation,
    stepTitle: step ? step.title : `خطوة ${trace.step_id}`,
    objectiveLabel: step ? step.objective.objective_title : trace.objective_id,
    matchedCurriculum: Boolean(step),
  };
}

/**
 * Checks whether `rhythmic_cloze` may be selected/approved for this trace and child,
 * failing closed when `childCommunicationMode` is unknown/null and respecting
 * `trace.policy_snapshot.allowRhythmicClozeForNonVerbal` for visual/card mode.
 */
export function isRhythmicClozeAllowedForTrace(
  trace: Pick<AdaptiveTraceRecord, 'policy_snapshot'>,
  childCommunicationMode?: ChildProfile['communication_mode'] | null
): RhythmicClozePolicyCheck {
  const normalizedMode =
    typeof childCommunicationMode === 'string'
      ? childCommunicationMode.trim()
      : '';

  if (!normalizedMode || !OFFICIAL_COMMUNICATION_MODE_SET.has(normalizedMode)) {
    return {
      allowed: false,
      reason: 'unknown_mode',
      noteAr: RHYTHMIC_CLOZE_UNKNOWN_MODE_MESSAGE,
    };
  }

  if (normalizedMode !== NON_VERBAL_COMMUNICATION_MODE) {
    return {
      allowed: true,
      reason: 'known_mode_allowed',
      noteAr: null,
    };
  }

  const allowedByPolicy = Boolean(
    trace.policy_snapshot?.allowRhythmicClozeForNonVerbal
  );
  if (!allowedByPolicy) {
    return {
      allowed: false,
      reason: 'policy_disallowed',
      noteAr:
        'ممنوعة وفق السياسة المعتمدة لهذا السجل (allowRhythmicClozeForNonVerbal = false) لأن نمط تواصل الطفل «بصري / بطاقات».',
    };
  }

  return {
    allowed: true,
    reason: 'policy_allowed',
    noteAr:
      'مسموحة وفق السياسة المعتمدة لهذا السجل (allowRhythmicClozeForNonVerbal = true)، وليست إلزامية.',
  };
}

/**
 * Filters, deduplicates, and sorts traces waiting for teacher review (`teacher_decision === 'pending'`).
 */
export function extractPendingTraces(
  traces: AdaptiveTraceRecord[]
): AdaptiveTraceRecord[] {
  const uniqueMap = new Map<string, AdaptiveTraceRecord>();
  for (const trace of traces) {
    if (trace.teacher_decision === 'pending' && trace.trace_id) {
      uniqueMap.set(trace.trace_id, trace);
    }
  }
  return Array.from(uniqueMap.values()).sort(
    (a, b) =>
      new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
  );
}

/**
 * Loads all pending `AdaptiveTraceRecord`s via `database.getAdaptiveTraces()`.
 */
export async function loadPendingAdaptiveTraces(
  database: DualSyncDatabase = db
): Promise<AdaptiveTraceRecord[]> {
  const allTraces = await database.getAdaptiveTraces();
  return extractPendingTraces(allTraces);
}

export function buildTeacherDecisionEventDetails(params: {
  trace: AdaptiveTraceRecord;
  decision: TeacherDecisionAction;
  appliedUiSupports: UiSensorySupportId[];
  appliedLinguisticStrategy: LinguisticStrategyId | null;
  teacherNote?: string;
}): TeacherDecisionEventDetails {
  const trimmedNote = params.teacherNote?.trim() || '';
  return {
    trace_id: params.trace.trace_id,
    child_id: params.trace.child_id,
    teacher_decision: params.decision,
    teacher_decision_label_ar: TEACHER_DECISION_LABELS_AR[params.decision],
    triggered_rule_id: params.trace.triggered_rule_id,
    recommended_ui_supports: [...params.trace.recommended_ui_supports],
    recommended_linguistic_strategy: params.trace.recommended_linguistic_strategy,
    applied_ui_supports: [...params.appliedUiSupports],
    applied_linguistic_strategy: params.appliedLinguisticStrategy,
    teacher_note: trimmedNote || null,
  };
}

export function formatSupportLabelsList(supports: UiSensorySupportId[]): string {
  if (!supports || supports.length === 0) return 'لا يوجد';
  return supports.map((id) => UI_SUPPORT_LABELS_AR[id] || id).join('، ');
}

export function formatStrategyLabel(
  strategy: LinguisticStrategyId | null
): string {
  if (!strategy) return 'لا توجد استراتيجية لغوية';
  return LINGUISTIC_STRATEGY_LABELS_AR[strategy] || strategy;
}

/**
 * Documents a teacher pedagogical decision (`accepted` | `modified` | `skipped`) on a pending
 * `AdaptiveTraceRecord` strictly using existing `database.getAdaptiveTraces()`,
 * `database.updateAdaptiveTrace()`, and `database.logSystemEvent()`.
 *
 * - Never mutates original recommendation fields, IDs, or policy snapshot/version.
 * - Does NOT invoke Gemini, alter prompts/cards, advance steps, or auto-apply UI changes.
 */
export async function submitTeacherDecision(
  input: SubmitTeacherDecisionInput,
  database: DualSyncDatabase = db
): Promise<TeacherDecisionResult> {
  const traceId = typeof input.trace_id === 'string' ? input.trace_id.trim() : '';
  if (!traceId) {
    return {
      ok: false,
      errorCode: 'TRACE_NOT_FOUND',
      errorMessage: MISSING_TRACE_ERROR_MESSAGE,
    };
  }

  if (inFlightTraceIds.has(traceId)) {
    return {
      ok: false,
      errorCode: 'DUPLICATE_IN_FLIGHT',
      errorMessage: DUPLICATE_IN_FLIGHT_ERROR_MESSAGE,
    };
  }

  inFlightTraceIds.add(traceId);

  try {
    // 1. Fetch authoritative record (hydrates cloud-only trace into localStorage if available)
    let matchingTraces: AdaptiveTraceRecord[];
    try {
      matchingTraces = await database.getAdaptiveTraces({ trace_id: traceId });
    } catch {
      return {
        ok: false,
        errorCode: 'UPDATE_FAILED',
        errorMessage: UPDATE_FAILED_ERROR_MESSAGE,
      };
    }

    const existingTrace = matchingTraces.find((t) => t.trace_id === traceId);
    if (!existingTrace) {
      return {
        ok: false,
        errorCode: 'TRACE_NOT_FOUND',
        errorMessage: MISSING_TRACE_ERROR_MESSAGE,
      };
    }

    // 2. Reject any second decision on a trace that is no longer pending
    if (existingTrace.teacher_decision !== 'pending') {
      return {
        ok: false,
        errorCode: 'ALREADY_DECIDED',
        errorMessage: ALREADY_DECIDED_ERROR_MESSAGE,
      };
    }

    // 3. Determine teacher-approved applied fields without touching original recommendation fields
    let appliedSupports: UiSensorySupportId[] = [];
    let appliedStrategy: LinguisticStrategyId | null = null;

    if (input.decision === 'accepted') {
      appliedSupports = Array.from(
        new Set(
          (existingTrace.recommended_ui_supports || []).filter((id) =>
            VALID_SUPPORT_SET.has(id)
          )
        )
      ) as UiSensorySupportId[];
      appliedStrategy = existingTrace.recommended_linguistic_strategy ?? null;
    } else if (input.decision === 'modified') {
      const requestedSupports = Array.isArray(input.appliedUiSupports)
        ? input.appliedUiSupports
        : [];
      for (const supportId of requestedSupports) {
        if (!VALID_SUPPORT_SET.has(supportId)) {
          return {
            ok: false,
            errorCode: 'INVALID_SUPPORT',
            errorMessage: INVALID_SUPPORT_ERROR_MESSAGE,
          };
        }
      }
      appliedSupports = Array.from(new Set(requestedSupports));

      const requestedStrategy =
        input.appliedLinguisticStrategy === undefined
          ? null
          : input.appliedLinguisticStrategy;
      if (
        requestedStrategy !== null &&
        !VALID_STRATEGY_SET.has(requestedStrategy)
      ) {
        return {
          ok: false,
          errorCode: 'INVALID_STRATEGY',
          errorMessage: INVALID_STRATEGY_ERROR_MESSAGE,
        };
      }
      appliedStrategy = requestedStrategy;
    } else {
      // 'skipped': valid pedagogical decision keeping the record and original recommendation intact
      appliedSupports = [];
      appliedStrategy = null;
    }

    // 3b. Hard Pedagogical Safety Gate for R1_BREAK_OR_REFUSAL (cannot be bypassed)
    if (existingTrace.triggered_rule_id === 'R1_BREAK_OR_REFUSAL') {
      if (input.decision === 'accepted') {
        if (
          appliedStrategy !== null ||
          !appliedSupports.includes('calm_break_pause')
        ) {
          return {
            ok: false,
            errorCode: 'R1_SAFETY_VIOLATION',
            errorMessage: R1_ACCEPT_INVALID_DATA_MESSAGE,
          };
        }
      } else if (input.decision === 'modified') {
        if (appliedStrategy !== null) {
          return {
            ok: false,
            errorCode: 'R1_SAFETY_VIOLATION',
            errorMessage: R1_STRATEGY_FORBIDDEN_MESSAGE,
          };
        }
        if (!appliedSupports.includes('calm_break_pause')) {
          return {
            ok: false,
            errorCode: 'R1_SAFETY_VIOLATION',
            errorMessage: R1_MISSING_BREAK_PAUSE_MESSAGE,
          };
        }
        const originalSupportSet = new Set<UiSensorySupportId>(
          existingTrace.recommended_ui_supports || []
        );
        const hasExtraSupport = appliedSupports.some(
          (supportId) => !originalSupportSet.has(supportId)
        );
        if (hasExtraSupport) {
          return {
            ok: false,
            errorCode: 'R1_SAFETY_VIOLATION',
            errorMessage: R1_EXTRA_SUPPORT_FORBIDDEN_MESSAGE,
          };
        }
      }
      // For 'skipped': appliedSupports stays [] and appliedStrategy stays null;
      // skipping documentation never overrides respecting the break/refusal.
    }

    // 4. Enforce communication mode & policy_snapshot rule for rhythmic_cloze (fail-closed if mode is unknown)
    if (appliedStrategy === 'rhythmic_cloze') {
      let commMode = input.childCommunicationMode ?? null;
      if (!commMode) {
        try {
          const allChildren = await database.getChildren();
          const child = allChildren.find(
            (c) => c.child_id === existingTrace.child_id
          );
          commMode = child?.communication_mode ?? null;
        } catch {
          commMode = null;
        }
      }

      const policyCheck = isRhythmicClozeAllowedForTrace(existingTrace, commMode);
      if (!policyCheck.allowed) {
        return {
          ok: false,
          errorCode:
            policyCheck.reason === 'unknown_mode'
              ? 'UNKNOWN_COMMUNICATION_MODE'
              : 'POLICY_DISALLOWED_STRATEGY',
          errorMessage:
            policyCheck.reason === 'unknown_mode'
              ? RHYTHMIC_CLOZE_UNKNOWN_MODE_MESSAGE
              : RHYTHMIC_CLOZE_POLICY_BLOCKED_MESSAGE,
        };
      }
    }

    // 5. Persist strictly via minimal whitelist patch so original recommendation, IDs, and policy stay immutable
    const minimalPatch: Pick<
      AdaptiveTraceRecord,
      'teacher_decision' | 'applied_ui_supports' | 'applied_linguistic_strategy'
    > = {
      teacher_decision: input.decision,
      applied_ui_supports: appliedSupports,
      applied_linguistic_strategy: appliedStrategy,
    };

    let updatedTrace: AdaptiveTraceRecord | null = null;
    try {
      updatedTrace = await database.updateAdaptiveTrace(
        existingTrace.trace_id,
        minimalPatch
      );
    } catch {
      return {
        ok: false,
        errorCode: 'UPDATE_FAILED',
        errorMessage: UPDATE_FAILED_ERROR_MESSAGE,
      };
    }

    if (
      !updatedTrace ||
      updatedTrace.trace_id !== existingTrace.trace_id ||
      updatedTrace.teacher_decision !== input.decision
    ) {
      return {
        ok: false,
        errorCode: 'UPDATE_FAILED',
        errorMessage: UPDATE_FAILED_ERROR_MESSAGE,
      };
    }

    // 6. Log TEACHER_DECISION event ONLY AFTER updateAdaptiveTrace() succeeds
    const decisionEventDetails = buildTeacherDecisionEventDetails({
      trace: updatedTrace,
      decision: input.decision,
      appliedUiSupports: updatedTrace.applied_ui_supports,
      appliedLinguisticStrategy: updatedTrace.applied_linguistic_strategy,
      teacherNote: input.teacherNote,
    });

    let updatedEvents: SystemEventRecord[] | undefined;
    let eventLogError: string | undefined;
    try {
      updatedEvents = await database.logSystemEvent({
        session_id: updatedTrace.session_id,
        activity_id: updatedTrace.activity_id,
        step_id: updatedTrace.step_id,
        event_type: 'TEACHER_DECISION',
        model_status: 'system_state',
        details: JSON.stringify(decisionEventDetails),
      });
    } catch {
      eventLogError =
        'تم حفظ قرار المعلمة في سجل التتبع، لكن تعذر تسجيل حدث التدقيق TEACHER_DECISION.';
    }

    let pendingTraces: AdaptiveTraceRecord[] = [];
    try {
      pendingTraces = await loadPendingAdaptiveTraces(database);
    } catch {
      pendingTraces = [];
    }

    return {
      ok: true,
      updatedTrace,
      pendingTraces,
      updatedEvents,
      decisionEventDetails,
      eventLogError,
    };
  } finally {
    inFlightTraceIds.delete(traceId);
  }
}

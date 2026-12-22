import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Coffee,
  Edit3,
  SkipForward,
  XCircle,
} from 'lucide-react';
import {
  AdaptiveRuleId,
  AdaptiveTraceRecord,
  ChildProfile,
  LinguisticStrategyId,
  UiSensorySupportId,
} from '../types';
import {
  LINGUISTIC_STRATEGY_LABELS_AR,
  UI_SUPPORT_LABELS_AR,
} from '../services/adaptiveEngine';
import {
  LINGUISTIC_STRATEGY_IDS,
  R1_PAUSE_NOTICE_AR,
  R1_SKIP_SAFETY_NOTICE_AR,
  TEACHER_DECISION_BANNER_AR,
  TEACHER_DECISION_LABELS_AR,
  TeacherDecisionResult,
  UI_SUPPORT_IDS,
  formatStrategyLabel,
  formatSupportLabelsList,
  isRhythmicClozeAllowedForTrace,
  resolveTraceCurriculumLabels,
} from '../services/teacherDecisionService';

interface AdaptiveDecisionPanelProps {
  pendingTraces: AdaptiveTraceRecord[];
  recentDecidedTraces: AdaptiveTraceRecord[];
  childrenList: ChildProfile[];
  ruleLabelsAr: Record<AdaptiveRuleId, string>;
  onSubmitDecision: (params: {
    trace_id: string;
    decision: 'accepted' | 'modified' | 'skipped';
    appliedUiSupports?: UiSensorySupportId[];
    appliedLinguisticStrategy?: LinguisticStrategyId | null;
    teacherNote?: string;
    childCommunicationMode?: ChildProfile['communication_mode'] | null;
  }) => Promise<TeacherDecisionResult>;
  latestWarningsByTraceId?: Record<string, { ruleCode: string; messageAr: string }[]>;
}

function formatArabicTimestamp(iso: string): string {
  try {
    return new Date(iso).toLocaleString('ar-SA', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function getDecisionBadgeStyle(status: AdaptiveTraceRecord['teacher_decision']): string {
  switch (status) {
    case 'accepted':
      return 'bg-emerald-100 text-emerald-900 border-emerald-300';
    case 'modified':
      return 'bg-sky-100 text-sky-900 border-sky-300';
    case 'skipped':
      return 'bg-slate-200 text-slate-800 border-slate-300';
    default:
      return 'bg-amber-100 text-amber-950 border-amber-300';
  }
}

export const AdaptiveDecisionPanel: React.FC<AdaptiveDecisionPanelProps> = ({
  pendingTraces,
  recentDecidedTraces,
  childrenList,
  ruleLabelsAr,
  onSubmitDecision,
  latestWarningsByTraceId = {},
}) => {
  const [editingTraceId, setEditingTraceId] = useState<string | null>(null);
  const [skippingTraceId, setSkippingTraceId] = useState<string | null>(null);

  const [draftSupports, setDraftSupports] = useState<UiSensorySupportId[]>([]);
  const [draftStrategy, setDraftStrategy] = useState<LinguisticStrategyId | null>(null);
  const [draftNote, setDraftNote] = useState<string>('');
  const [skipNote, setSkipNote] = useState<string>('');

  const [savingTraceIds, setSavingTraceIds] = useState<Record<string, boolean>>({});
  const [errorByTraceId, setErrorByTraceId] = useState<Record<string, string>>({});

  if (pendingTraces.length === 0 && recentDecidedTraces.length === 0) {
    return null;
  }

  const getChildProfile = (childId: string): ChildProfile | undefined =>
    childrenList.find((c) => c.child_id === childId);

  const openModifyMode = (trace: AdaptiveTraceRecord) => {
    const isBreakRule = trace.triggered_rule_id === 'R1_BREAK_OR_REFUSAL';
    const child = getChildProfile(trace.child_id);
    const rhythmicCheck = isRhythmicClozeAllowedForTrace(
      trace,
      child?.communication_mode ?? null
    );
    const initialStrategy = isBreakRule
      ? null
      : trace.recommended_linguistic_strategy === 'rhythmic_cloze' &&
        !rhythmicCheck.allowed
      ? null
      : trace.recommended_linguistic_strategy;

    const initialSupports: UiSensorySupportId[] = isBreakRule
      ? Array.from(
          new Set([
            'calm_break_pause' as UiSensorySupportId,
            ...(trace.recommended_ui_supports || []),
          ])
        )
      : [...(trace.recommended_ui_supports || [])];

    setSkippingTraceId(null);
    setSkipNote('');
    setEditingTraceId(trace.trace_id);
    setDraftSupports(initialSupports);
    setDraftStrategy(initialStrategy);
    setDraftNote('');
    setErrorByTraceId((prev) => {
      const next = { ...prev };
      delete next[trace.trace_id];
      return next;
    });
  };

  const cancelModifyMode = () => {
    setEditingTraceId(null);
    setDraftSupports([]);
    setDraftStrategy(null);
    setDraftNote('');
  };

  const openSkipMode = (traceId: string) => {
    setEditingTraceId(null);
    setDraftNote('');
    setSkippingTraceId(traceId);
    setSkipNote('');
    setErrorByTraceId((prev) => {
      const next = { ...prev };
      delete next[traceId];
      return next;
    });
  };

  const cancelSkipMode = () => {
    setSkippingTraceId(null);
    setSkipNote('');
  };

  const toggleDraftSupport = (
    supportId: UiSensorySupportId,
    isBreakRule: boolean
  ) => {
    if (isBreakRule && supportId === 'calm_break_pause') {
      return;
    }
    setDraftSupports((prev) =>
      prev.includes(supportId)
        ? prev.filter((id) => id !== supportId)
        : [...prev, supportId]
    );
  };

  const executeDecision = async (
    trace: AdaptiveTraceRecord,
    decision: 'accepted' | 'modified' | 'skipped'
  ) => {
    if (savingTraceIds[trace.trace_id]) return;

    const child = getChildProfile(trace.child_id);

    setSavingTraceIds((prev) => ({ ...prev, [trace.trace_id]: true }));
    setErrorByTraceId((prev) => {
      const next = { ...prev };
      delete next[trace.trace_id];
      return next;
    });

    try {
      const result = await onSubmitDecision({
        trace_id: trace.trace_id,
        decision,
        appliedUiSupports: decision === 'modified' ? draftSupports : undefined,
        appliedLinguisticStrategy:
          decision === 'modified' ? draftStrategy : undefined,
        teacherNote:
          decision === 'modified'
            ? draftNote
            : decision === 'skipped'
            ? skipNote
            : undefined,
        childCommunicationMode: child?.communication_mode ?? null,
      });

      if (!result.ok) {
        setErrorByTraceId((prev) => ({
          ...prev,
          [trace.trace_id]:
            result.errorMessage ||
            'تعذر حفظ قرار المعلمة. بقي السجل قيد الانتظار.',
        }));
        return;
      }

      if (editingTraceId === trace.trace_id) {
        cancelModifyMode();
      }
      if (skippingTraceId === trace.trace_id) {
        cancelSkipMode();
      }
    } finally {
      setSavingTraceIds((prev) => {
        const next = { ...prev };
        delete next[trace.trace_id];
        return next;
      });
    }
  };

  return (
    <section
      aria-label="إدارة قرارات المعلمة حول توصيات محرك التكيف"
      className="space-y-4"
    >
      {/* Header summary for pending queue */}
      {pendingTraces.length > 0 && (
        <div className="bg-white border-2 border-[#457B9D]/30 rounded-3xl px-5 py-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <ClipboardCheck className="w-5 h-5 text-[#457B9D] shrink-0" />
            <div>
              <h2 className="text-base font-bold text-[#1D3557]">
                التوصيات المعلقة بانتظار قرار المعلمة ({pendingTraces.length})
              </h2>
              <p className="text-xs text-slate-600">
                تبقى هذه التوصيات محفوظة وقابلة للمراجعة حتى عند تغيير الخطوة أو النشاط أو إعادة تحميل الصفحة.
              </p>
            </div>
          </div>
          <span className="text-xs font-bold px-3 py-1 rounded-lg bg-[#1D3557] text-white">
            {TEACHER_DECISION_BANNER_AR}
          </span>
        </div>
      )}

      {/* Pending Trace Cards */}
      {pendingTraces.map((trace) => {
        const isBreakRule = trace.triggered_rule_id === 'R1_BREAK_OR_REFUSAL';
        const isSaving = Boolean(savingTraceIds[trace.trace_id]);
        const isEditing = editingTraceId === trace.trace_id;
        const isSkipping = skippingTraceId === trace.trace_id;
        const traceError = errorByTraceId[trace.trace_id];
        const child = getChildProfile(trace.child_id);
        const curriculumLabels = resolveTraceCurriculumLabels(trace);
        const rhythmicPolicy = isRhythmicClozeAllowedForTrace(
          trace,
          child?.communication_mode ?? null
        );
        const isAcceptBlockedByR1 =
          isBreakRule &&
          (trace.recommended_linguistic_strategy !== null ||
            !trace.recommended_ui_supports.includes('calm_break_pause'));
        const isAcceptBlockedByPolicy =
          isAcceptBlockedByR1 ||
          (trace.recommended_linguistic_strategy === 'rhythmic_cloze' &&
            !rhythmicPolicy.allowed);
        const warnings = latestWarningsByTraceId[trace.trace_id] || [];
        const modifiableSupportIds: readonly UiSensorySupportId[] = isBreakRule
          ? Array.from(
              new Set([
                'calm_break_pause' as UiSensorySupportId,
                ...(trace.recommended_ui_supports || []),
              ])
            )
          : UI_SUPPORT_IDS;

        return (
          <article
            key={trace.trace_id}
            data-trace-id={trace.trace_id}
            className={`rounded-3xl border-2 p-5 sm:p-6 shadow-xs space-y-4 ${
              isBreakRule
                ? 'bg-amber-50 border-amber-400'
                : 'bg-white border-[#457B9D]'
            }`}
          >
            {/* Card Header */}
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200/80 pb-3">
              <div className="flex items-start gap-2.5">
                {isBreakRule ? (
                  <Coffee className="w-5 h-5 text-amber-800 shrink-0 mt-0.5" />
                ) : (
                  <ClipboardCheck className="w-5 h-5 text-[#457B9D] shrink-0 mt-0.5" />
                )}
                <div className="space-y-1">
                  <h3 className="text-base sm:text-lg font-bold text-[#1D3557]">
                    توصية محرك التكيف التربوي
                  </h3>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
                    <span>
                      الطفل: <strong>{trace.child_alias || trace.child_id}</strong> (
                      <span className="font-mono-num">{trace.child_id}</span>)
                    </span>
                    <span>
                      النشاط: <strong>{curriculumLabels.activityTitle}</strong>
                    </span>
                    <span>
                      الخطوة: <strong>{curriculumLabels.stepTitle}</strong>
                    </span>
                    <span>
                      الهدف: <strong>{curriculumLabels.objectiveLabel}</strong>
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500">
                    <span>
                      التاريخ: <span className="font-mono-num">{formatArabicTimestamp(trace.created_at)}</span>
                    </span>
                    <span>
                      المعرف: <span className="font-mono-num">{trace.trace_id}</span>
                    </span>
                    <span>
                      السياسة: <span className="font-mono-num">{trace.policy_version}</span>
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`text-xs font-bold px-3 py-1 rounded-lg border ${getDecisionBadgeStyle(
                    trace.teacher_decision
                  )}`}
                >
                  حالة القرار: {TEACHER_DECISION_LABELS_AR[trace.teacher_decision]}
                </span>
                <span className="text-xs font-bold px-3 py-1 rounded-lg bg-[#EBF5FB] text-[#1D3557] border border-[#90CAF9]">
                  القاعدة: {trace.triggered_rule_id}
                </span>
              </div>
            </div>

            {/* Mandatory Banner */}
            <div className="bg-[#1D3557] text-white rounded-2xl px-4 py-2.5 text-xs sm:text-sm font-bold">
              {TEACHER_DECISION_BANNER_AR}
            </div>

            {/* Special Break / Refusal Notice */}
            {isBreakRule && (
              <div className="bg-amber-100 border-2 border-amber-500 rounded-2xl p-4 text-sm font-bold text-amber-950">
                ⏸️ تنبيه الاستراحة والتهدئة: {R1_PAUSE_NOTICE_AR}
              </div>
            )}

            {/* Original Recommendation Details (READ-ONLY) */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs sm:text-sm">
              <div className="bg-[#F7F9F9] border border-slate-200 rounded-2xl p-4 space-y-2">
                <div className="font-bold text-[#1D3557]">
                  القاعدة التربوية (الأصلية):{' '}
                  {ruleLabelsAr[trace.triggered_rule_id] || trace.triggered_rule_id}
                </div>
                {trace.secondary_rule_ids && trace.secondary_rule_ids.length > 0 && (
                  <div className="text-xs text-slate-600">
                    قواعد ثانوية مرافقة:{' '}
                    {trace.secondary_rule_ids
                      .map((r) => `${r} (${ruleLabelsAr[r] || r})`)
                      .join(' · ')}
                  </div>
                )}
                <p className="text-slate-700 leading-relaxed">{trace.rule_based_reason}</p>
              </div>

              <div className="bg-[#F7F9F9] border border-slate-200 rounded-2xl p-4 space-y-2">
                <div className="font-bold text-[#1D3557]">
                  حالة الهدف المسجلة ({curriculumLabels.objectiveLabel}):
                </div>
                <div className="text-xs font-bold">
                  النتيجة:{' '}
                  <span
                    className={
                      trace.objective_achieved ? 'text-emerald-800' : 'text-amber-900'
                    }
                  >
                    {trace.objective_achieved
                      ? 'تحقق الهدف التعليمي'
                      : 'الهدف لم يكتمل بعد'}
                  </span>
                </div>
                <div className="text-xs text-slate-600">
                  معرف الهدف: <span className="font-mono-num">{trace.objective_id}</span>
                </div>
                {trace.teacher_overrode_achievement && (
                  <div className="text-xs text-amber-900 font-bold">
                    تم تعديل تقييم تحقيق الهدف من قبل المعلمة عند الرصد.
                  </div>
                )}
              </div>

              <div className="bg-[#F7F9F9] border border-slate-200 rounded-2xl p-4 space-y-2">
                <div className="font-bold text-[#1D3557]">
                  الدعم الحسي / الواجهة المقترح أصلاً (محفوظ كما هو):
                </div>
                {trace.recommended_ui_supports.length > 0 ? (
                  <ul className="list-disc pr-5 space-y-1 text-xs text-[#1D3557]">
                    {trace.recommended_ui_supports.map((supId) => (
                      <li key={supId}>{UI_SUPPORT_LABELS_AR[supId] || supId}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs text-slate-600">
                    لا توجد تعديلات واجهة إضافية مقترحة لهذه المحاولة.
                  </p>
                )}
              </div>

              <div className="bg-[#F7F9F9] border border-slate-200 rounded-2xl p-4 space-y-2">
                <div className="font-bold text-[#1D3557]">
                  الاستراتيجية اللغوية المقترحة أصلاً (محفوظة كما هي):
                </div>
                <p className="text-xs font-bold text-[#1D3557]">
                  {formatStrategyLabel(trace.recommended_linguistic_strategy)}
                </p>
                <p className="text-[11px] text-slate-500">
                  توثيق القرار هنا لا يطبق التعديل تلقائياً على الشاشة ولا يستدعي Gemini.
                </p>
              </div>
            </div>

            {/* Policy / R1 note when direct Accept is blocked */}
            {isAcceptBlockedByPolicy && (
              <div className="bg-amber-50 border border-amber-300 rounded-2xl p-3 text-xs text-amber-950 font-bold">
                {isAcceptBlockedByR1
                  ? '⚠️ بيانات توصية R1_BREAK_OR_REFUSAL غير متسقة (يجب توفر وقفة الاستراحة calm_break_pause وأن تكون الاستراتيجية null). لا يمكن قبولها مباشرة.'
                  : rhythmicPolicy.reason === 'unknown_mode'
                  ? `⚠️ ${rhythmicPolicy.noteAr}`
                  : '⚠️ لا يمكن قبول الاستراتيجية المقترحة (rhythmic_cloze) مباشرة لأن سياسة هذا السجل تمنعها مع نمط «بصري / بطاقات». يُرجى تعديل التوصية أو تخطيها.'}
              </div>
            )}

            {/* Consistency Warnings (in-memory from fresh submission if present) */}
            {warnings.length > 0 && (
              <div className="bg-amber-50 border border-amber-300 rounded-2xl p-3.5 text-xs text-amber-950 space-y-1">
                <div className="font-bold flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 text-amber-700" />
                  <span>تنبيهات الاتساق المسجلة:</span>
                </div>
                <ul className="list-disc pr-5 space-y-0.5">
                  {warnings.map((w, idx) => (
                    <li key={`${w.ruleCode}-${idx}`}>
                      <strong>[{w.ruleCode}]</strong> {w.messageAr}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Error Banner */}
            {traceError && (
              <div
                role="alert"
                className="bg-red-50 border-2 border-red-300 rounded-2xl p-3.5 text-xs sm:text-sm font-bold text-red-900 flex items-start gap-2"
              >
                <XCircle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
                <span>{traceError}</span>
              </div>
            )}

            {/* Primary Decision Buttons */}
            {!isEditing && !isSkipping && (
              <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-200/80">
                <button
                  type="button"
                  disabled={isSaving || isAcceptBlockedByPolicy}
                  onClick={() => executeDecision(trace, 'accepted')}
                  className="px-4 py-2.5 rounded-xl bg-emerald-700 text-white text-sm font-bold hover:bg-emerald-800 disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2 calm-transition"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>{isSaving ? 'جاري الحفظ...' : 'قبول التوصية'}</span>
                </button>

                <button
                  type="button"
                  disabled={isSaving}
                  onClick={() => openModifyMode(trace)}
                  className="px-4 py-2.5 rounded-xl bg-[#457B9D] text-white text-sm font-bold hover:bg-[#1D3557] disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2 calm-transition"
                >
                  <Edit3 className="w-4 h-4" />
                  <span>تعديل التوصية</span>
                </button>

                <button
                  type="button"
                  disabled={isSaving}
                  onClick={() => openSkipMode(trace.trace_id)}
                  className="px-4 py-2.5 rounded-xl bg-white border-2 border-slate-300 text-[#1D3557] text-sm font-bold hover:bg-slate-100 disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2 calm-transition"
                >
                  <SkipForward className="w-4 h-4" />
                  <span>تخطي التوصية</span>
                </button>
              </div>
            )}

            {/* Inline Modify Mode */}
            {isEditing && (
              <div className="bg-sky-50/70 border-2 border-[#457B9D] rounded-2xl p-4 space-y-4">
                <div className="text-sm font-bold text-[#1D3557]">
                  تعديل التوصية قبل اعتمادها (تبقى التوصية الأصلية محفوظة دون تغيير):
                </div>

                {isBreakRule && (
                  <div className="bg-amber-100 border-2 border-amber-500 rounded-xl px-3.5 py-2.5 text-xs font-bold text-amber-950">
                    ⏸️ تنبيه أمان (R1_BREAK_OR_REFUSAL): هذه الحالة تستوجب التوقف المؤقت واحترام رفض الطفل. يظل دعم الاستراحة إلزامياً ولا يُسمح بإضافة دعم خارج التوصية الأصلية أو اختيار أي استراتيجية لغوية.
                  </div>
                )}

                {/* UI Support Checkboxes */}
                <div className="space-y-2">
                  <div className="text-xs font-bold text-[#1D3557]">
                    {isBreakRule
                      ? 'الدعم المسموح في حالة الاستراحة/الرفض (الاستراحة إلزامية، ويمكن إزالة الدعم الثانوي فقط):'
                      : 'الدعم الحسي والواجهة الذي تعتمده المعلمة:'}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {modifiableSupportIds.map((supportId) => {
                      const isMandatoryBreak =
                        isBreakRule && supportId === 'calm_break_pause';
                      const checked =
                        isMandatoryBreak || draftSupports.includes(supportId);
                      return (
                        <label
                          key={supportId}
                          className={`flex items-start gap-2 p-2.5 rounded-xl border text-xs calm-transition ${
                            isMandatoryBreak
                              ? 'bg-amber-50 border-amber-400 font-bold text-amber-950 cursor-not-allowed'
                              : checked
                              ? 'bg-white border-[#457B9D] font-bold text-[#1D3557] cursor-pointer'
                              : 'bg-white/70 border-slate-200 text-slate-700 cursor-pointer'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={isSaving || isMandatoryBreak}
                            onChange={() =>
                              toggleDraftSupport(supportId, isBreakRule)
                            }
                            className="mt-0.5 accent-[#1D3557]"
                          />
                          <div className="space-y-0.5">
                            <div>{UI_SUPPORT_LABELS_AR[supportId]}</div>
                            {isMandatoryBreak && (
                              <div className="text-[11px] font-normal text-amber-900">
                                دعم أساسي إلزامي في قاعدة R1 — لا يمكن إلغاء تحديده.
                              </div>
                            )}
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </div>

                {/* Linguistic Strategy Radios */}
                <div className="space-y-2">
                  <div className="text-xs font-bold text-[#1D3557]">
                    الاستراتيجية اللغوية التي تعتمدها المعلمة (بدون استدعاء Gemini):
                  </div>
                  <div className="space-y-1.5">
                    <label
                      className={`flex items-center gap-2 p-2.5 rounded-xl border text-xs calm-transition ${
                        draftStrategy === null || isBreakRule
                          ? 'bg-white border-[#457B9D] font-bold text-[#1D3557]'
                          : 'bg-white/70 border-slate-200 text-slate-700'
                      } ${isBreakRule ? 'cursor-not-allowed' : 'cursor-pointer'}`}
                    >
                      <input
                        type="radio"
                        name={`strategy-${trace.trace_id}`}
                        checked={draftStrategy === null || isBreakRule}
                        disabled={isSaving || isBreakRule}
                        onChange={() => setDraftStrategy(null)}
                        className="accent-[#1D3557]"
                      />
                      <span>لا توجد استراتيجية لغوية</span>
                    </label>

                    {!isBreakRule &&
                      LINGUISTIC_STRATEGY_IDS.map((strategyId) => {
                        if (
                          strategyId === 'rhythmic_cloze' &&
                          !rhythmicPolicy.allowed
                        ) {
                          return null;
                        }
                        const checked = draftStrategy === strategyId;
                        return (
                          <label
                            key={strategyId}
                            className={`flex items-start gap-2 p-2.5 rounded-xl border text-xs cursor-pointer calm-transition ${
                              checked
                                ? 'bg-white border-[#457B9D] font-bold text-[#1D3557]'
                                : 'bg-white/70 border-slate-200 text-slate-700'
                            }`}
                          >
                            <input
                              type="radio"
                              name={`strategy-${trace.trace_id}`}
                              checked={checked}
                              disabled={isSaving}
                              onChange={() => setDraftStrategy(strategyId)}
                              className="mt-0.5 accent-[#1D3557]"
                            />
                            <div className="space-y-0.5">
                              <div>{LINGUISTIC_STRATEGY_LABELS_AR[strategyId]}</div>
                              {strategyId === 'rhythmic_cloze' &&
                                rhythmicPolicy.noteAr && (
                                  <div className="text-[11px] font-normal text-sky-900">
                                    {rhythmicPolicy.noteAr}
                                  </div>
                                )}
                            </div>
                          </label>
                        );
                      })}
                  </div>
                  {isBreakRule && (
                    <p className="text-[11px] text-amber-950 bg-amber-50 border border-amber-300 rounded-xl px-3 py-2 font-bold">
                      تم قفل الاستراتيجية اللغوية على «لا توجد استراتيجية لغوية» لأن قاعدة R1_BREAK_OR_REFUSAL تمنع توليد تعليمات جديدة أو استدعاء Gemini.
                    </p>
                  )}
                  {!isBreakRule &&
                    !rhythmicPolicy.allowed &&
                    rhythmicPolicy.noteAr && (
                      <p className="text-[11px] text-amber-900 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
                        ملاحظة سياسة: {rhythmicPolicy.noteAr}
                      </p>
                    )}
                </div>

                {/* Optional Teacher Rationale Note */}
                <div className="space-y-1.5">
                  <label
                    htmlFor={`modify-note-${trace.trace_id}`}
                    className="block text-xs font-bold text-[#1D3557]"
                  >
                    ملاحظة المعلمة التفسيرية حول سبب التعديل (اختياري):
                  </label>
                  <textarea
                    id={`modify-note-${trace.trace_id}`}
                    rows={2}
                    disabled={isSaving}
                    value={draftNote}
                    onChange={(e) => setDraftNote(e.target.value)}
                    placeholder="اكتبي سبب التعديل لتوثيقه ضمن حدث TEACHER_DECISION..."
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-[#1D3557] focus:outline-none focus:border-[#457B9D]"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    disabled={isSaving}
                    onClick={() => executeDecision(trace, 'modified')}
                    className="px-4 py-2.5 rounded-xl bg-[#1D3557] text-white text-sm font-bold hover:bg-[#1D3557]/90 disabled:opacity-50 disabled:cursor-not-allowed calm-transition"
                  >
                    {isSaving ? 'جاري حفظ التعديل...' : 'حفظ التعديل'}
                  </button>
                  <button
                    type="button"
                    disabled={isSaving}
                    onClick={cancelModifyMode}
                    className="px-4 py-2.5 rounded-xl bg-white border border-slate-300 text-slate-700 text-sm font-bold hover:bg-slate-100 disabled:opacity-50 calm-transition"
                  >
                    إلغاء التعديل
                  </button>
                </div>
              </div>
            )}

            {/* Inline Skip Confirmation */}
            {isSkipping && (
              <div className="bg-slate-100 border-2 border-slate-300 rounded-2xl p-4 space-y-3">
                <div className="text-sm font-bold text-[#1D3557]">
                  تخطي التوصية (قرار تربوي موثق — لا يُحذف السجل ولا التوصية الأصلية):
                </div>
                <p className="text-xs text-slate-600">
                  سيُحفظ القرار كـ «متخطاة» مع قائمة دعم معتمدة فارغة واستراتيجية لغوية فارغة (null).
                </p>
                {isBreakRule && (
                  <div className="bg-amber-100 border border-amber-400 rounded-xl px-3 py-2 text-xs font-bold text-amber-950">
                    ⏸️ {R1_SKIP_SAFETY_NOTICE_AR}
                  </div>
                )}
                <div className="space-y-1.5">
                  <label
                    htmlFor={`skip-note-${trace.trace_id}`}
                    className="block text-xs font-bold text-[#1D3557]"
                  >
                    سبب التخطي (اختياري):
                  </label>
                  <textarea
                    id={`skip-note-${trace.trace_id}`}
                    rows={2}
                    disabled={isSaving}
                    value={skipNote}
                    onChange={(e) => setSkipNote(e.target.value)}
                    placeholder="اكتبي سبب التخطي لتوثيقه ضمن حدث TEACHER_DECISION..."
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-[#1D3557] focus:outline-none focus:border-[#457B9D]"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    disabled={isSaving}
                    onClick={() => executeDecision(trace, 'skipped')}
                    className="px-4 py-2.5 rounded-xl bg-slate-800 text-white text-sm font-bold hover:bg-slate-900 disabled:opacity-50 disabled:cursor-not-allowed calm-transition"
                  >
                    {isSaving ? 'جاري حفظ التخطي...' : 'تأكيد التخطي'}
                  </button>
                  <button
                    type="button"
                    disabled={isSaving}
                    onClick={cancelSkipMode}
                    className="px-4 py-2.5 rounded-xl bg-white border border-slate-300 text-slate-700 text-sm font-bold hover:bg-slate-100 disabled:opacity-50 calm-transition"
                  >
                    إلغاء
                  </button>
                </div>
              </div>
            )}
          </article>
        );
      })}

      {/* Recent Decided Traces (Recorded Confirmation) */}
      {recentDecidedTraces.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-3xl p-5 space-y-3">
          <div className="text-sm font-bold text-[#1D3557]">
            قرارات المعلمة الموثقة خلال الجلسة الحالية ({recentDecidedTraces.length})
          </div>
          <div className="space-y-3">
            {recentDecidedTraces.map((trace) => {
              const curriculumLabels = resolveTraceCurriculumLabels(trace);
              return (
                <div
                  key={trace.trace_id}
                  className="bg-[#F7F9F9] border border-slate-200 rounded-2xl p-3.5 text-xs space-y-1.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-bold text-[#1D3557]">
                      {trace.child_alias || trace.child_id} · {curriculumLabels.objectiveLabel} ·{' '}
                      <span className="font-mono-num text-slate-500">{trace.trace_id}</span>
                    </div>
                    <span
                      className={`font-bold px-2.5 py-0.5 rounded-lg border ${getDecisionBadgeStyle(
                        trace.teacher_decision
                      )}`}
                    >
                      {TEACHER_DECISION_LABELS_AR[trace.teacher_decision]}
                    </span>
                  </div>
                  <div className="text-slate-600">
                    <strong>التوصية الأصلية:</strong>{' '}
                    {formatSupportLabelsList(trace.recommended_ui_supports)} |{' '}
                    {formatStrategyLabel(trace.recommended_linguistic_strategy)}
                  </div>
                  <div className="text-[#1D3557]">
                    <strong>القرار المعتمد:</strong>{' '}
                    {formatSupportLabelsList(trace.applied_ui_supports)} |{' '}
                    {formatStrategyLabel(trace.applied_linguistic_strategy)}
                  </div>
                  {trace.triggered_rule_id === 'R1_BREAK_OR_REFUSAL' &&
                    trace.teacher_decision === 'skipped' && (
                      <div className="bg-amber-50 border border-amber-300 rounded-xl px-3 py-2 text-[11px] font-bold text-amber-950">
                        ⏸️ {R1_SKIP_SAFETY_NOTICE_AR}
                      </div>
                    )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
};

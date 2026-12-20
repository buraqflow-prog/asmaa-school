import React, { useEffect, useMemo, useState } from 'react';
import {
  ActiveCommunicationChannel,
  ActiveSupportType,
  ActivityId,
  AttemptEvaluationInput,
  AttemptValidationResult,
  ChildProfile,
  ChildRequestType,
  InitiationType,
  InteractionPartner,
  ObjectiveEvidenceKey,
  ObjectiveEvidenceRecord,
  ObservedBehavior,
  PrimaryCommunicationChannel,
  ResponseIndependence,
  ResponseType,
  SensoryContextType,
  StepObjectiveDefinition,
  SupportLevel,
  SupportType,
} from '../types';
import {
  EVIDENCE_KEY_LABELS_AR,
  evaluateObjectiveEvidence,
  validateAttemptConsistency,
} from '../services/adaptiveEngine';
import {
  AdaptiveSubmissionResult,
  TeacherLogSubmissionPayload,
} from '../services/adaptiveSessionController';
import { AlertTriangle, Check, Info, ShieldAlert, X } from 'lucide-react';

interface ResponseLogModalProps {
  isOpen: boolean;
  onClose: () => void;
  sessionId: string;
  turnId: string;
  activityId: ActivityId;
  variation: string;
  stepId: number;
  stepObjective: StepObjectiveDefinition;
  currentChild: ChildProfile | null;
  defaultResponseType?: ResponseType;
  defaultSupportLevel?: SupportLevel;
  defaultInteractionPartner?: InteractionPartner;
  selectedCardLabel?: string | null;
  waitElapsedSec: number;
  requiresPeerCooperation?: boolean;
  onSaveLog: (
    data: TeacherLogSubmissionPayload
  ) => Promise<AdaptiveSubmissionResult>;
}

type EvidenceChoiceState = boolean | null | undefined;

const OBSERVED_BEHAVIOR_OPTIONS: Array<{
  value: ObservedBehavior;
  description: string;
}> = [
  { value: 'تحقق الهدف', description: 'استوفى الطفل الاستجابة المطلوبة للهدف' },
  { value: 'محاولة جزئية', description: 'بدأ الاستجابة أو حقق جزءاً من الأدلة' },
  { value: 'عدم ظهور استجابة', description: 'لم تصدر استجابة خلال مهلة الانتظار' },
  { value: 'تكرار اللفظ (مصاداة)', description: 'كرر العبارة أو جزءاً منها لفظياً' },
  { value: 'رفض النشاط', description: 'أظهر رفضاً صريحاً أو انسحاباً من المهمة' },
];

const ACTIVE_CHANNEL_OPTIONS: ActiveCommunicationChannel[] = [
  'كلام',
  'اختيار صورة',
  'إشارة',
  'تفاعل مع زميل',
];

const INDEPENDENCE_OPTIONS: Array<{
  value: ResponseIndependence;
  hint: string;
}> = [
  { value: 'مستقل', hint: 'استجاب الطفل دون أي دعم أو تلميح' },
  { value: 'بمساعدة', hint: 'استجاب الطفل بعد تقديم دعم فعلي محدد' },
  { value: 'لم تُلاحظ استجابة', hint: 'لم تظهر استجابة قابلة للملاحظة' },
];

const ACTIVE_SUPPORT_OPTIONS: ActiveSupportType[] = [
  'إعادة التعليمات',
  'تبسيط لغوي',
  'تلميح بصري',
  'مساعدة بشرية',
];

const CHILD_REQUEST_OPTIONS: ChildRequestType[] = [
  'طلب إعادة التعليمات',
  'طلب المساعدة',
  'طلب الاستراحة',
];

const SENSORY_CONTEXT_OPTIONS: SensoryContextType[] = [
  'بيئة هادئة ومناسبة',
  'انزعاج من الصوت',
  'تشتت بصري من البطاقات',
  'إجهاد / حاجة للحركة',
];

const LEGACY_RESPONSE_TYPES: ResponseType[] = [
  'كلام',
  'اختيار صورة',
  'إشارة',
  'تفاعل مع زميل',
  'صمت / انتظار هادئ',
];

const LEGACY_INITIATION_TYPES: InitiationType[] = [
  'مبادرة ذاتية',
  'استجابة بعد التعليمة',
  'استجابة بعد تلميح',
];

const LEGACY_SUPPORT_LEVELS: SupportLevel[] = [
  'مستقل',
  'إعادة',
  'تبسيط',
  'خياران بصريان',
  'تلميح بصري',
  'مساعدة بشرية',
];

const LEGACY_PARTNERS: InteractionPartner[] = [
  'أسماء',
  'المعلم',
  'زميل فعلي',
  'المجموعة',
];

function buildEvidenceRecordFromChoices(
  requiredKeys: ObjectiveEvidenceKey[],
  choices: Partial<Record<ObjectiveEvidenceKey, EvidenceChoiceState>>
): ObjectiveEvidenceRecord {
  const record: ObjectiveEvidenceRecord = {
    appropriate_channel_used: (choices.appropriate_channel_used ??
      null) as unknown as boolean,
  };

  for (const key of requiredKeys) {
    const val = choices[key];
    if (key === 'appropriate_channel_used') {
      record.appropriate_channel_used = (val === undefined
        ? null
        : val) as unknown as boolean;
    } else {
      record[key] = val === undefined ? null : val;
    }
  }

  return record;
}

export interface ResponseLogSubmissionOutcome {
  saved: boolean;
  validation: AttemptValidationResult | null;
  errorMessage: string | null;
}

/**
 * Executes teacher log submission with strict error handling:
 * - Always clears saving state in `finally`
 * - Never calls `onClose` when `!result.saved` or when an exception is thrown
 * - Surfaces a clear Arabic error message on failure
 */
export async function executeTeacherLogSubmission(params: {
  payload: TeacherLogSubmissionPayload;
  onSaveLog: (
    data: TeacherLogSubmissionPayload
  ) => Promise<AdaptiveSubmissionResult>;
  onClose: () => void;
  setSaving: (saving: boolean) => void;
  setServerValidation: (validation: AttemptValidationResult | null) => void;
  setSubmissionError: (error: string | null) => void;
}): Promise<ResponseLogSubmissionOutcome> {
  const {
    payload,
    onSaveLog,
    onClose,
    setSaving,
    setServerValidation,
    setSubmissionError,
  } = params;

  setSubmissionError(null);
  setServerValidation(null);
  setSaving(true);

  try {
    const result = await onSaveLog(payload);
    if (!result || !result.saved) {
      const validation = result?.validation ?? null;
      const hasBlockingErrors =
        Boolean(validation && validation.blockingErrors.length > 0);
      const errorMessage =
        result?.errorMessage?.trim() ||
        (!hasBlockingErrors
          ? 'تعذر حفظ المحاولة. يرجى مراجعة البيانات والمحاولة مرة أخرى.'
          : null);

      setServerValidation(validation);
      setSubmissionError(errorMessage);
      return {
        saved: false,
        validation,
        errorMessage,
      };
    }

    setServerValidation(null);
    setSubmissionError(null);
    onClose();
    return {
      saved: true,
      validation: result.validation,
      errorMessage: null,
    };
  } catch (err) {
    const details = err instanceof Error && err.message.trim() ? err.message.trim() : '';
    const errorMessage = details
      ? `تعذر حفظ المحاولة بسبب خطأ أثناء الإرسال: ${details}`
      : 'تعذر حفظ المحاولة بسبب خطأ غير متوقع أثناء الإرسال. يرجى المحاولة مرة أخرى.';
    setSubmissionError(errorMessage);
    return {
      saved: false,
      validation: null,
      errorMessage,
    };
  } finally {
    setSaving(false);
  }
}

export const ResponseLogModal: React.FC<ResponseLogModalProps> = ({
  isOpen,
  onClose,
  stepId,
  stepObjective,
  currentChild,
  defaultResponseType = 'اختيار صورة',
  defaultSupportLevel = 'مستقل',
  defaultInteractionPartner = 'أسماء',
  selectedCardLabel,
  waitElapsedSec,
  requiresPeerCooperation = false,
  onSaveLog,
}) => {
  // ===== 6 ORTHOGONAL DIMENSIONS (never pre-filled with speculative guesses) =====
  const [observedBehavior, setObservedBehavior] = useState<ObservedBehavior | null>(null);
  const [communicationChannels, setCommunicationChannels] = useState<ActiveCommunicationChannel[]>([]);
  const [primaryCommunicationChannel, setPrimaryCommunicationChannel] =
    useState<PrimaryCommunicationChannel>('بدون قناة تواصل نشطة');
  const [channelsConfirmed, setChannelsConfirmed] = useState<boolean>(false);

  const [responseIndependence, setResponseIndependence] = useState<ResponseIndependence | null>(
    null
  );
  const [supportTypes, setSupportTypes] = useState<SupportType[]>([]);
  const [primarySupportType, setPrimarySupportType] = useState<SupportType | null>(null);

  const [childRequests, setChildRequests] = useState<ChildRequestType[]>([]);
  const [noDirectChildRequest, setNoDirectChildRequest] = useState<boolean>(false);
  const [sensoryContext, setSensoryContext] = useState<SensoryContextType[]>([]);

  // ===== OBJECTIVE EVIDENCE CHECKLIST (each required_evidence key starts unset) =====
  const [evidenceChoices, setEvidenceChoices] = useState<
    Partial<Record<ObjectiveEvidenceKey, EvidenceChoiceState>>
  >({});

  // ===== V6 OVERRIDE STATE =====
  const [teacherOverrodeAchievement, setTeacherOverrodeAchievement] = useState<boolean>(false);
  const [overrideAchievementValue, setOverrideAchievementValue] = useState<boolean>(true);

  // ===== LEGACY FIELDS (kept strictly separate for reports/Excel compatibility) =====
  const [responseType, setResponseType] = useState<ResponseType>(defaultResponseType);
  const [initiationType, setInitiationType] = useState<InitiationType>('استجابة بعد التعليمة');
  const [supportLevel, setSupportLevel] = useState<SupportLevel>(defaultSupportLevel);
  const [interactionPartner, setInteractionPartner] =
    useState<InteractionPartner>(defaultInteractionPartner);
  const [peerCooperation, setPeerCooperation] = useState<boolean | null>(
    requiresPeerCooperation ? true : null
  );
  const [noteText, setNoteText] = useState<string>('');

  // ===== SUBMISSION & VALIDATION FEEDBACK =====
  const [saving, setSaving] = useState(false);
  const [completenessErrors, setCompletenessErrors] = useState<string[]>([]);
  const [serverValidation, setServerValidation] = useState<AttemptValidationResult | null>(null);
  const [submissionError, setSubmissionError] = useState<string | null>(null);

  const clearServerFeedback = () => {
    setServerValidation(null);
    setSubmissionError(null);
  };

  // Reset form cleanly whenever modal opens or step/objective changes
  useEffect(() => {
    if (isOpen) {
      setObservedBehavior(null);
      setCommunicationChannels([]);
      setPrimaryCommunicationChannel('بدون قناة تواصل نشطة');
      setChannelsConfirmed(false);
      setResponseIndependence(null);
      setSupportTypes([]);
      setPrimarySupportType(null);
      setChildRequests([]);
      setNoDirectChildRequest(false);
      setSensoryContext([]);
      setEvidenceChoices({});
      setTeacherOverrodeAchievement(false);
      setOverrideAchievementValue(true);

      setResponseType(defaultResponseType);
      setSupportLevel(defaultSupportLevel);
      setInteractionPartner(defaultInteractionPartner);
      setInitiationType(
        defaultSupportLevel === 'مستقل' ? 'استجابة بعد التعليمة' : 'استجابة بعد تلميح'
      );
      setPeerCooperation(requiresPeerCooperation ? true : null);
      setNoteText('');

      setCompletenessErrors([]);
      setServerValidation(null);
      setSubmissionError(null);
    }
  }, [
    isOpen,
    stepObjective.objective_id,
    defaultResponseType,
    defaultSupportLevel,
    defaultInteractionPartner,
    requiresPeerCooperation,
  ]);

  const evidenceRecordPreview = useMemo(
    () => buildEvidenceRecordFromChoices(stepObjective.required_evidence, evidenceChoices),
    [stepObjective.required_evidence, evidenceChoices]
  );

  const allDimensionsReadyForPreview = useMemo(() => {
    const allEvidenceSelected = stepObjective.required_evidence.every(
      (k) => evidenceChoices[k] !== undefined
    );
    return Boolean(
      observedBehavior &&
        channelsConfirmed &&
        responseIndependence &&
        supportTypes.length > 0 &&
        primarySupportType &&
        sensoryContext.length > 0 &&
        allEvidenceSelected
    );
  }, [
    observedBehavior,
    channelsConfirmed,
    responseIndependence,
    supportTypes.length,
    primarySupportType,
    sensoryContext.length,
    stepObjective.required_evidence,
    evidenceChoices,
  ]);

  const previewAttemptInput = useMemo<AttemptEvaluationInput | null>(() => {
    if (!observedBehavior || !responseIndependence || !primarySupportType) {
      return null;
    }

    const evEvalPreview = evaluateObjectiveEvidence(
      {
        observed_behavior: observedBehavior,
        communication_channels: communicationChannels,
        primary_communication_channel: primaryCommunicationChannel,
        response_independence: responseIndependence,
        support_types: supportTypes,
        primary_support_type: primarySupportType,
        child_requests: childRequests,
        sensory_context: sensoryContext,
        evidence_record: evidenceRecordPreview,
        wait_elapsed_sec: waitElapsedSec,
      },
      stepObjective
    );

    let computedObjectiveAchieved: boolean | undefined = undefined;
    if (observedBehavior === 'عدم ظهور استجابة' || observedBehavior === 'رفض النشاط') {
      computedObjectiveAchieved = false;
    } else if (teacherOverrodeAchievement) {
      computedObjectiveAchieved =
        evEvalPreview.behaviorEvidenceDiscrepancy === 'claimed_achieved_with_missing_evidence'
          ? true
          : overrideAchievementValue;
    } else if (observedBehavior === 'تحقق الهدف' && evEvalPreview.allEvidenceMet) {
      computedObjectiveAchieved = true;
    } else {
      computedObjectiveAchieved = false;
    }

    return {
      observed_behavior: observedBehavior,
      communication_channels: communicationChannels,
      primary_communication_channel: primaryCommunicationChannel,
      response_independence: responseIndependence,
      support_types: supportTypes,
      primary_support_type: primarySupportType,
      child_requests: childRequests,
      sensory_context: sensoryContext,
      evidence_record: evidenceRecordPreview,
      objective_achieved: computedObjectiveAchieved,
      teacher_overrode_achievement: teacherOverrodeAchievement,
      note_text: noteText,
      wait_elapsed_sec: waitElapsedSec,
    };
  }, [
    observedBehavior,
    communicationChannels,
    primaryCommunicationChannel,
    responseIndependence,
    supportTypes,
    primarySupportType,
    childRequests,
    sensoryContext,
    evidenceRecordPreview,
    stepObjective,
    teacherOverrodeAchievement,
    overrideAchievementValue,
    noteText,
    waitElapsedSec,
  ]);

  const liveEvidenceEval = useMemo(() => {
    if (!previewAttemptInput) return null;
    return evaluateObjectiveEvidence(previewAttemptInput, stepObjective);
  }, [previewAttemptInput, stepObjective]);

  const liveValidation = useMemo(() => {
    if (!previewAttemptInput) return null;
    return validateAttemptConsistency(previewAttemptInput, stepObjective);
  }, [previewAttemptInput, stepObjective]);

  if (!isOpen) return null;

  // ===== HANDLERS FOR 6 DIMENSIONS =====
  const toggleActiveChannel = (channel: ActiveCommunicationChannel) => {
    clearServerFeedback();
    setChannelsConfirmed(true);
    setCommunicationChannels((prev) => {
      const exists = prev.includes(channel);
      const next = exists ? prev.filter((c) => c !== channel) : [...prev, channel];
      if (next.length === 0) {
        setPrimaryCommunicationChannel('بدون قناة تواصل نشطة');
      } else if (
        primaryCommunicationChannel === 'بدون قناة تواصل نشطة' ||
        !next.includes(primaryCommunicationChannel as ActiveCommunicationChannel)
      ) {
        setPrimaryCommunicationChannel(exists ? next[0] : channel);
      }
      return next;
    });
  };

  const selectNoActiveChannel = () => {
    clearServerFeedback();
    setChannelsConfirmed(true);
    setCommunicationChannels([]);
    setPrimaryCommunicationChannel('بدون قناة تواصل نشطة');
  };

  const selectNoSupport = () => {
    clearServerFeedback();
    setSupportTypes(['بدون دعم إضافي']);
    setPrimarySupportType('بدون دعم إضافي');
  };

  const toggleActiveSupport = (support: ActiveSupportType) => {
    clearServerFeedback();
    setSupportTypes((prev) => {
      const withoutNone = prev.filter((s) => s !== 'بدون دعم إضافي');
      const exists = withoutNone.includes(support);
      const next: SupportType[] = exists
        ? withoutNone.filter((s) => s !== support)
        : [...withoutNone, support];

      if (next.length === 0) {
        setPrimarySupportType(null);
      } else if (!primarySupportType || !next.includes(primarySupportType)) {
        setPrimarySupportType(exists ? next[0] : support);
      }
      return next;
    });
  };

  const toggleChildRequest = (req: ChildRequestType) => {
    clearServerFeedback();
    setNoDirectChildRequest(false);
    setChildRequests((prev) =>
      prev.includes(req) ? prev.filter((r) => r !== req) : [...prev, req]
    );
  };

  const selectNoDirectRequest = () => {
    clearServerFeedback();
    setChildRequests([]);
    setNoDirectChildRequest(true);
  };

  const toggleSensoryContext = (ctx: SensoryContextType) => {
    clearServerFeedback();
    if (ctx === 'بيئة هادئة ومناسبة') {
      setSensoryContext((prev) =>
        prev.includes('بيئة هادئة ومناسبة') ? [] : ['بيئة هادئة ومناسبة']
      );
      return;
    }

    setSensoryContext((prev) => {
      const withoutCalm = prev.filter((s) => s !== 'بيئة هادئة ومناسبة');
      return withoutCalm.includes(ctx)
        ? withoutCalm.filter((s) => s !== ctx)
        : [...withoutCalm, ctx];
    });
  };

  const setEvidenceChoice = (key: ObjectiveEvidenceKey, val: boolean | null) => {
    clearServerFeedback();
    setEvidenceChoices((prev) => ({
      ...prev,
      [key]: val,
    }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const missingFields: string[] = [];

    if (!observedBehavior) {
      missingFields.push('يرجى تحديد السلوك الملاحظ للطفل (البعد 1).');
    }
    if (!channelsConfirmed) {
      missingFields.push('يرجى تحديد قناة التواصل المستخدمة أو اختيار (بدون قناة تواصل نشطة) (البعد 2).');
    }
    if (!responseIndependence) {
      missingFields.push('يرجى تحديد استقلالية الاستجابة (البعد 3).');
    }
    if (supportTypes.length === 0 || !primarySupportType) {
      missingFields.push('يرجى تحديد نوع الدعم المقدم أو اختيار (بدون دعم إضافي) (البعد 4).');
    }
    if (sensoryContext.length === 0) {
      missingFields.push('يرجى تحديد السياق الحسي والبيئي للمحاولة (البعد 6).');
    }

    const missingEvidenceKeys = stepObjective.required_evidence.filter(
      (key) => evidenceChoices[key] === undefined
    );
    if (missingEvidenceKeys.length > 0) {
      const labels = missingEvidenceKeys.map((k) => EVIDENCE_KEY_LABELS_AR[k]).join('، ');
      missingFields.push(`يرجى تحديد حالة كل دليل من أدلة الهدف المطلوبة (${labels}).`);
    }

    if (missingFields.length > 0 || !previewAttemptInput) {
      setCompletenessErrors(missingFields);
      return;
    }

    setCompletenessErrors([]);
    await executeTeacherLogSubmission({
      payload: {
        response_type: responseType,
        initiation_type: initiationType,
        support_level: supportLevel,
        interaction_partner: interactionPartner,
        peer_cooperation: peerCooperation,
        note_text: noteText,
        attemptInput: previewAttemptInput,
      },
      onSaveLog,
      onClose,
      setSaving,
      setServerValidation,
      setSubmissionError,
    });
  };

  const activeValidationToDisplay =
    serverValidation ?? (allDimensionsReadyForPreview ? liveValidation : null);

  const showV6DiscrepancyControls =
    liveEvidenceEval !== null && liveEvidenceEval.behaviorEvidenceDiscrepancy !== 'none';

  return (
    <div
      className="fixed inset-0 z-50 bg-[#1D3557]/45 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="log-modal-title"
    >
      <div className="bg-white border border-slate-200 rounded-2xl max-w-3xl w-full p-6 shadow-sm max-h-[92vh] overflow-y-auto">
        <div className="flex items-center justify-between pb-4 border-b border-slate-200">
          <div>
            <h2 id="log-modal-title" className="text-xl font-bold text-[#1D3557]">
              📝 تسجيل ملاحظة المعلم وتقييم الهدف التعليمي
            </h2>
            <p className="text-sm text-slate-600 mt-1">
              الطفل الحالي:{' '}
              <strong className="text-[#1D3557]">
                {currentChild ? `${currentChild.avatar_symbol} ${currentChild.alias}` : 'غير محدد'}
              </strong>{' '}
              · الخطوة {stepId} · زمن الانتظار: {waitElapsedSec} ث
              {selectedCardLabel ? ` · البطاقة المختارة: (${selectedCardLabel})` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-800"
            aria-label="إغلاق"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Step Objective Banner */}
        <div className="mt-4 bg-[#EBF5FB]/70 border border-[#90CAF9] rounded-xl p-3.5 space-y-1">
          <div className="text-xs font-bold text-[#457B9D]">
            الهدف التعليمي للخطوة ({stepObjective.objective_id}):
          </div>
          <div className="text-sm font-bold text-[#1D3557]">{stepObjective.objective_title}</div>
          <p className="text-xs text-slate-700 leading-relaxed">
            معيار التحقق: {stepObjective.verification_rubric_ar}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="mt-5 space-y-6">
          {/* 1. Dimension 1: Observed Behavior */}
          <div className="space-y-2">
            <label className="block text-sm font-bold text-[#1D3557]">
              1. السلوك الملاحظ تجاه المهمة (بُعد 1): *
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {OBSERVED_BEHAVIOR_OPTIONS.map((opt) => {
                const active = observedBehavior === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => {
                      setObservedBehavior(opt.value);
                      clearServerFeedback();
                    }}
                    className={`p-3 rounded-xl border-2 text-right calm-transition ${
                      active
                        ? 'bg-[#D8E2DC]/80 border-[#1D3557] text-[#1D3557]'
                        : 'bg-[#F7F9F9] border-slate-200 text-[#1D3557] hover:bg-[#D8E2DC]/30'
                    }`}
                  >
                    <div className="font-bold text-sm">{opt.value}</div>
                    <div className="text-xs text-slate-600 mt-0.5">{opt.description}</div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 2. Dimension 2: Communication Channels + Primary Communication Channel */}
          <div className="space-y-2.5">
            <label className="block text-sm font-bold text-[#1D3557]">
              2. قنوات التواصل المستخدمة والقناة الأساسية (بُعد 2): *
            </label>
            <div className="flex flex-wrap gap-2">
              {ACTIVE_CHANNEL_OPTIONS.map((channel) => {
                const active = communicationChannels.includes(channel);
                return (
                  <button
                    key={channel}
                    type="button"
                    onClick={() => toggleActiveChannel(channel)}
                    className={`py-2 px-3.5 rounded-lg text-xs font-bold border calm-transition ${
                      active
                        ? 'bg-[#1D3557] text-white border-[#1D3557]'
                        : 'bg-[#F7F9F9] text-[#1D3557] border-slate-200 hover:bg-[#D8E2DC]/50'
                    }`}
                  >
                    {channel}
                  </button>
                );
              })}
              <button
                type="button"
                onClick={selectNoActiveChannel}
                className={`py-2 px-3.5 rounded-lg text-xs font-bold border calm-transition ${
                  channelsConfirmed && communicationChannels.length === 0
                    ? 'bg-amber-700 text-white border-amber-700'
                    : 'bg-[#F7F9F9] text-slate-700 border-slate-300 hover:bg-amber-50'
                }`}
              >
                بدون قناة تواصل نشطة
              </button>
            </div>

            {communicationChannels.length > 0 && (
              <div className="bg-[#F7F9F9] border border-slate-200 rounded-xl p-3 space-y-2">
                <span className="block text-xs font-bold text-[#1D3557]">
                  اختر القناة التواصلية الأساسية من بين القنوات المختارة:
                </span>
                <div className="flex flex-wrap gap-2">
                  {communicationChannels.map((ch) => (
                    <button
                      key={ch}
                      type="button"
                      onClick={() => {
                        setPrimaryCommunicationChannel(ch);
                        clearServerFeedback();
                      }}
                      className={`py-1.5 px-3 rounded-lg text-xs font-bold border calm-transition ${
                        primaryCommunicationChannel === ch
                          ? 'bg-emerald-700 text-white border-emerald-700'
                          : 'bg-white text-[#1D3557] border-slate-300'
                      }`}
                    >
                      أساسية: {ch}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* 3. Dimension 3: Response Independence */}
          <div className="space-y-2">
            <label className="block text-sm font-bold text-[#1D3557]">
              3. استقلالية الاستجابة (بُعد 3): *
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {INDEPENDENCE_OPTIONS.map((opt) => {
                const active = responseIndependence === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => {
                      setResponseIndependence(opt.value);
                      clearServerFeedback();
                    }}
                    className={`p-3 rounded-xl border-2 text-right calm-transition ${
                      active
                        ? 'bg-[#1D3557] text-white border-[#1D3557]'
                        : 'bg-[#F7F9F9] text-[#1D3557] border-slate-200 hover:bg-[#D8E2DC]/40'
                    }`}
                  >
                    <div className="font-bold text-sm">{opt.value}</div>
                    <div
                      className={`text-xs mt-0.5 ${
                        active ? 'text-slate-200' : 'text-slate-600'
                      }`}
                    >
                      {opt.hint}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 4. Dimension 4: Support Types + Primary Support Type */}
          <div className="space-y-2.5">
            <label className="block text-sm font-bold text-[#1D3557]">
              4. نوع الدعم المستخدم فعلياً والدعم الأساسي (بُعد 4): *
            </label>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={selectNoSupport}
                className={`py-2 px-3.5 rounded-lg text-xs font-bold border calm-transition ${
                  supportTypes.includes('بدون دعم إضافي')
                    ? 'bg-emerald-700 text-white border-emerald-700'
                    : 'bg-[#F7F9F9] text-[#1D3557] border-slate-200 hover:bg-emerald-50'
                }`}
              >
                بدون دعم إضافي
              </button>
              {ACTIVE_SUPPORT_OPTIONS.map((sup) => {
                const active = supportTypes.includes(sup);
                return (
                  <button
                    key={sup}
                    type="button"
                    onClick={() => toggleActiveSupport(sup)}
                    className={`py-2 px-3.5 rounded-lg text-xs font-bold border calm-transition ${
                      active
                        ? 'bg-[#1D3557] text-white border-[#1D3557]'
                        : 'bg-[#F7F9F9] text-[#1D3557] border-slate-200 hover:bg-[#D8E2DC]/50'
                    }`}
                  >
                    {sup}
                  </button>
                );
              })}
            </div>

            {supportTypes.some((s) => s !== 'بدون دعم إضافي') && (
              <div className="bg-[#F7F9F9] border border-slate-200 rounded-xl p-3 space-y-2">
                <span className="block text-xs font-bold text-[#1D3557]">
                  حدد نوع الدعم الأساسي من بين أنواع الدعم المختارة:
                </span>
                <div className="flex flex-wrap gap-2">
                  {supportTypes.map((sup) => (
                    <button
                      key={sup}
                      type="button"
                      onClick={() => {
                        setPrimarySupportType(sup);
                        clearServerFeedback();
                      }}
                      className={`py-1.5 px-3 rounded-lg text-xs font-bold border calm-transition ${
                        primarySupportType === sup
                          ? 'bg-emerald-700 text-white border-emerald-700'
                          : 'bg-white text-[#1D3557] border-slate-300'
                      }`}
                    >
                      أساسي: {sup}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* 5. Dimension 5: Child Direct Requests */}
          <div className="space-y-2">
            <label className="block text-sm font-bold text-[#1D3557]">
              5. طلبات الطفل المباشرة (بُعد 5 — اختياري / متعدد):
            </label>
            <div className="flex flex-wrap gap-2">
              {CHILD_REQUEST_OPTIONS.map((req) => {
                const active = childRequests.includes(req);
                return (
                  <button
                    key={req}
                    type="button"
                    onClick={() => toggleChildRequest(req)}
                    className={`py-2 px-3.5 rounded-lg text-xs font-bold border calm-transition ${
                      active
                        ? req === 'طلب الاستراحة'
                          ? 'bg-amber-700 text-white border-amber-700'
                          : 'bg-[#1D3557] text-white border-[#1D3557]'
                        : 'bg-[#F7F9F9] text-[#1D3557] border-slate-200 hover:bg-[#D8E2DC]/50'
                    }`}
                  >
                    {req}
                  </button>
                );
              })}
              <button
                type="button"
                onClick={selectNoDirectRequest}
                className={`py-2 px-3.5 rounded-lg text-xs font-bold border calm-transition ${
                  noDirectChildRequest && childRequests.length === 0
                    ? 'bg-slate-700 text-white border-slate-700'
                    : 'bg-[#F7F9F9] text-slate-700 border-slate-200 hover:bg-slate-100'
                }`}
              >
                لا توجد طلبات مباشرة
              </button>
            </div>
          </div>

          {/* 6. Dimension 6: Sensory Context */}
          <div className="space-y-2">
            <label className="block text-sm font-bold text-[#1D3557]">
              6. السياق الحسي والبيئي (بُعد 6): *
            </label>
            <div className="flex flex-wrap gap-2">
              {SENSORY_CONTEXT_OPTIONS.map((ctx) => {
                const active = sensoryContext.includes(ctx);
                return (
                  <button
                    key={ctx}
                    type="button"
                    onClick={() => toggleSensoryContext(ctx)}
                    className={`py-2 px-3.5 rounded-lg text-xs font-bold border calm-transition ${
                      active
                        ? ctx === 'بيئة هادئة ومناسبة'
                          ? 'bg-emerald-700 text-white border-emerald-700'
                          : 'bg-amber-700 text-white border-amber-700'
                        : 'bg-[#F7F9F9] text-[#1D3557] border-slate-200 hover:bg-[#D8E2DC]/50'
                    }`}
                  >
                    {ctx}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 7. Objective Evidence Checklist (ONLY currentStep.objective.required_evidence) */}
          <div className="bg-[#F7F9F9] border-2 border-slate-200 rounded-2xl p-4 space-y-3">
            <div>
              <h3 className="text-sm font-bold text-[#1D3557]">
                7. قائمة التحقق من أدلة الهدف المطلوبة لهذه الخطوة: *
              </h3>
              <p className="text-xs text-slate-600 mt-0.5">
                حدد حالة كل دليل بدقة (نعم / لا / لم تتوفر فرصة للملاحظة) دون افتراض مسبق:
              </p>
            </div>

            <div className="space-y-2.5">
              {stepObjective.required_evidence.map((evKey) => {
                const currentVal = evidenceChoices[evKey];
                return (
                  <div
                    key={evKey}
                    className="bg-white border border-slate-200 rounded-xl p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                  >
                    <span className="text-xs sm:text-sm font-bold text-[#1D3557]">
                      {EVIDENCE_KEY_LABELS_AR[evKey]}
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => setEvidenceChoice(evKey, true)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold border calm-transition ${
                          currentVal === true
                            ? 'bg-emerald-700 text-white border-emerald-700'
                            : 'bg-[#F7F9F9] text-[#1D3557] border-slate-300 hover:bg-emerald-50'
                        }`}
                      >
                        نعم
                      </button>
                      <button
                        type="button"
                        onClick={() => setEvidenceChoice(evKey, false)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold border calm-transition ${
                          currentVal === false
                            ? 'bg-red-700 text-white border-red-700'
                            : 'bg-[#F7F9F9] text-[#1D3557] border-slate-300 hover:bg-red-50'
                        }`}
                      >
                        لا
                      </button>
                      <button
                        type="button"
                        onClick={() => setEvidenceChoice(evKey, null)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold border calm-transition ${
                          currentVal === null
                            ? 'bg-slate-700 text-white border-slate-700'
                            : 'bg-[#F7F9F9] text-slate-700 border-slate-300 hover:bg-slate-100'
                        }`}
                      >
                        لم تتوفر فرصة للملاحظة
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* 8. V6 Discrepancy & Teacher Override Box */}
          {showV6DiscrepancyControls && liveEvidenceEval && (
            <div className="bg-amber-50 border-2 border-amber-300 rounded-2xl p-4 space-y-3">
              <div className="flex items-start gap-2 text-amber-950">
                <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5 text-amber-700" />
                <div className="text-xs sm:text-sm font-bold">
                  {liveEvidenceEval.behaviorEvidenceDiscrepancy ===
                  'claimed_achieved_with_missing_evidence'
                    ? 'تعارض بين السلوك الملاحظ (تحقق الهدف) ونقص بعض أدلة الهدف المطلوبة (قاعدة V6): يتطلب اعتماد التجاوز التفسيري مع ملاحظة لا تقل عن 5 أحرف أو استكمال الأدلة.'
                    : 'تم تحديد جميع أدلة الهدف الإجرائية بينما السلوك المسجل ليس (تحقق الهدف) (قاعدة V6): يمكنك الإبقاء على عدم اكتمال الهدف أو تأكيد تجاوز المعلم مع ملاحظة تفسيرية.'}
                </div>
              </div>

              <label className="flex items-center gap-2 text-xs sm:text-sm font-bold text-[#1D3557] cursor-pointer">
                <input
                  type="checkbox"
                  checked={teacherOverrodeAchievement}
                  onChange={(e) => {
                    setTeacherOverrodeAchievement(e.target.checked);
                    clearServerFeedback();
                  }}
                  className="w-4 h-4 accent-[#1D3557]"
                />
                <span>
                  تفعيل اعتماد التجاوز التفسيري من المعلم (teacher_overrode_achievement) مع كتابة ملاحظة توضيحية (5 أحرف فأكثر)
                </span>
              </label>

              {teacherOverrodeAchievement &&
                liveEvidenceEval.behaviorEvidenceDiscrepancy ===
                  'all_evidence_met_but_behavior_not_achieved' && (
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-bold text-[#1D3557]">نتيجة تحقق الهدف المعتمدة بالتجاوز:</span>
                    <button
                      type="button"
                      onClick={() => setOverrideAchievementValue(false)}
                      className={`px-3 py-1.5 rounded-lg font-bold border ${
                        !overrideAchievementValue
                          ? 'bg-[#1D3557] text-white border-[#1D3557]'
                          : 'bg-white text-[#1D3557] border-slate-300'
                      }`}
                    >
                      غير مكتمل رغم توفر الأدلة
                    </button>
                    <button
                      type="button"
                      onClick={() => setOverrideAchievementValue(true)}
                      className={`px-3 py-1.5 rounded-lg font-bold border ${
                        overrideAchievementValue
                          ? 'bg-emerald-700 text-white border-emerald-700'
                          : 'bg-white text-[#1D3557] border-slate-300'
                      }`}
                    >
                      تأكيد تحقق الهدف
                    </button>
                  </div>
                )}
            </div>
          )}

          {/* 9. Legacy Compatibility Section (Strictly separated for Reports & Excel) */}
          <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-3">
            <div className="flex items-center gap-2 text-xs font-bold text-slate-700">
              <Info className="w-4 h-4 text-[#457B9D]" />
              <span>حقول التوافق مع التقارير وملف Excel (منفصلة عن الأبعاد الستة لمحرك التكيف):</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block font-bold text-[#1D3557] mb-1">
                  تصنيف الاستجابة للتقارير:
                </label>
                <select
                  value={responseType}
                  onChange={(e) => setResponseType(e.target.value as ResponseType)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 font-bold text-[#1D3557]"
                >
                  {LEGACY_RESPONSE_TYPES.map((rt) => (
                    <option key={rt} value={rt}>
                      {rt}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-bold text-[#1D3557] mb-1">
                  مستوى الدعم للتقارير:
                </label>
                <select
                  value={supportLevel}
                  onChange={(e) => setSupportLevel(e.target.value as SupportLevel)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 font-bold text-[#1D3557]"
                >
                  {LEGACY_SUPPORT_LEVELS.map((sl) => (
                    <option key={sl} value={sl}>
                      {sl}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-bold text-[#1D3557] mb-1">
                  المبادرة / التوقيت:
                </label>
                <select
                  value={initiationType}
                  onChange={(e) => setInitiationType(e.target.value as InitiationType)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 font-bold text-[#1D3557]"
                >
                  {LEGACY_INITIATION_TYPES.map((it) => (
                    <option key={it} value={it}>
                      {it}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-bold text-[#1D3557] mb-1">
                  شريك التفاعل:
                </label>
                <select
                  value={interactionPartner}
                  onChange={(e) =>
                    setInteractionPartner(e.target.value as InteractionPartner)
                  }
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 font-bold text-[#1D3557]"
                >
                  {LEGACY_PARTNERS.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {requiresPeerCooperation && (
              <div className="flex flex-wrap items-center gap-2 text-xs pt-1">
                <span className="font-bold text-[#1D3557]">التعاون مع الزميل:</span>
                <button
                  type="button"
                  onClick={() => setPeerCooperation(true)}
                  className={`px-3 py-1 rounded-lg font-bold border ${
                    peerCooperation === true
                      ? 'bg-emerald-700 text-white border-emerald-700'
                      : 'bg-white text-[#1D3557] border-slate-300'
                  }`}
                >
                  تحقق التعاون
                </button>
                <button
                  type="button"
                  onClick={() => setPeerCooperation(false)}
                  className={`px-3 py-1 rounded-lg font-bold border ${
                    peerCooperation === false
                      ? 'bg-red-700 text-white border-red-700'
                      : 'bg-white text-[#1D3557] border-slate-300'
                  }`}
                >
                  لم يتحقق
                </button>
                <button
                  type="button"
                  onClick={() => setPeerCooperation(null)}
                  className={`px-3 py-1 rounded-lg font-bold border ${
                    peerCooperation === null
                      ? 'bg-slate-700 text-white border-slate-700'
                      : 'bg-white text-slate-700 border-slate-300'
                  }`}
                >
                  غير محدد
                </button>
              </div>
            )}
          </div>

          {/* 10. Teacher Note */}
          <div>
            <label
              htmlFor="teacher-free-note"
              className="block text-sm font-bold text-[#1D3557] mb-1.5"
            >
              ملاحظة المعلم {teacherOverrodeAchievement ? '(إلزامية 5 أحرف فأكثر للتجاوز)' : '(اختياري)'}:
            </label>
            <textarea
              id="teacher-free-note"
              rows={2}
              value={noteText}
              onChange={(e) => {
                setNoteText(e.target.value);
                clearServerFeedback();
              }}
              placeholder="اكتب ملاحظتك الواقعية حول استجابة الطفل..."
              className="w-full rounded-xl border border-slate-300 bg-[#F7F9F9] px-3.5 py-2.5 text-sm text-[#1D3557] focus:outline-none focus:border-[#1D3557]"
            />
          </div>

          {/* Completeness Errors */}
          {completenessErrors.length > 0 && (
            <div
              role="alert"
              className="bg-red-50 border-2 border-red-300 rounded-xl p-3.5 space-y-1 text-xs text-red-900"
            >
              <div className="font-bold flex items-center gap-1.5">
                <ShieldAlert className="w-4 h-4 text-red-700" />
                <span>حقول مطلوبة قبل التقييم والحفظ:</span>
              </div>
              <ul className="list-disc pr-5 space-y-0.5">
                {completenessErrors.map((err, idx) => (
                  <li key={idx}>{err}</li>
                ))}
              </ul>
            </div>
          )}

          {/* Submission / Integrity Error */}
          {submissionError && (
            <div
              role="alert"
              className="bg-red-50 border-2 border-red-400 rounded-xl p-3.5 space-y-1 text-xs text-red-950"
            >
              <div className="font-bold flex items-center gap-1.5">
                <ShieldAlert className="w-4 h-4 text-red-700" />
                <span>تعذر حفظ المحاولة:</span>
              </div>
              <p className="font-medium leading-relaxed">{submissionError}</p>
            </div>
          )}

          {/* Consistency Blocking Errors & Warnings (V1..V6) */}
          {activeValidationToDisplay && activeValidationToDisplay.blockingErrors.length > 0 && (
            <div
              role="alert"
              className="bg-red-50 border-2 border-red-400 rounded-xl p-3.5 space-y-1.5 text-xs text-red-950"
            >
              <div className="font-bold flex items-center gap-1.5">
                <ShieldAlert className="w-4 h-4 text-red-700" />
                <span>أخطاء اتساق تمنع الحفظ (يجب تصحيحها أولاً):</span>
              </div>
              <ul className="list-disc pr-5 space-y-1">
                {activeValidationToDisplay.blockingErrors.map((issue, idx) => (
                  <li key={`${issue.ruleCode}-${idx}`}>
                    <strong>[{issue.ruleCode}]</strong> {issue.messageAr}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {activeValidationToDisplay && activeValidationToDisplay.warnings.length > 0 && (
            <div className="bg-amber-50 border border-amber-300 rounded-xl p-3 space-y-1 text-xs text-amber-950">
              <div className="font-bold flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 text-amber-700" />
                <span>تنبيهات اتساق:</span>
              </div>
              <ul className="list-disc pr-5 space-y-0.5">
                {activeValidationToDisplay.warnings.map((issue, idx) => (
                  <li key={`${issue.ruleCode}-${idx}`}>
                    <strong>[{issue.ruleCode}]</strong> {issue.messageAr}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-200">
            <button
              type="button"
              onClick={onClose}
              className="py-2.5 px-4 rounded-xl border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap shrink-0"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={saving}
              className="py-2.5 px-6 rounded-xl bg-emerald-700 text-white text-sm font-bold hover:bg-emerald-800 flex items-center gap-2 whitespace-nowrap shrink-0"
            >
              <Check className="w-4 h-4" />
              <span>{saving ? 'جاري التقييم والحفظ...' : 'تقييم وحفظ المحاولة'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

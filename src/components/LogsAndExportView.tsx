import React, { useState } from 'react';
import {
  AdaptiveTraceRecord,
  InitiationType,
  InteractionPartner,
  ObservationRecord,
  ResponseType,
  SupportLevel,
  SystemEventRecord,
  TurnRecord,
} from '../types';
import {
  buildAdaptiveTracesCsvContent,
  buildAdaptiveTracesCsvFilename,
  buildFullBackupFilename,
  copyTextSafely,
} from '../services/researchExportService';
import {
  Download,
  Edit3,
  Trash2,
  Check,
  X,
  FileSpreadsheet,
  Database,
  Copy,
  RefreshCw,
  ChevronDown,
  ChevronUp,
  FileJson,
  AlertCircle,
} from 'lucide-react';

interface LogsAndExportViewProps {
  observations: ObservationRecord[];
  systemEvents: SystemEventRecord[];
  turns: TurnRecord[];
  adaptiveTraces: AdaptiveTraceRecord[];
  adaptiveTracesLoading?: boolean;
  adaptiveTracesError?: string | null;
  onReloadAdaptiveTraces?: () => void;
  onExportFullBackupJSON: () => string;
  supabaseMigrationSql: string;
  onUpdateObservation: (
    observation_id: string,
    updates: {
      note_text: string;
      response_type: ResponseType;
      support_level: SupportLevel;
      initiation_type: InitiationType;
      interaction_partner: InteractionPartner;
    }
  ) => Promise<void>;
  onDeleteObservation: (observation_id: string) => Promise<void>;
  onDeleteSystemEvent: (event_id: string) => Promise<void>;
  onOpenNewObservationModal: () => void;
}

const ACTIVITY_LABELS: Record<string, string> = {
  greeting: 'الوحدة 1: التحية',
  turn_taking: 'الوحدة 2: انتظار الدور',
  classroom_participation: 'الوحدة 3: المشاركة الصفية',
};

const TEACHER_DECISION_LABELS: Record<AdaptiveTraceRecord['teacher_decision'], string> = {
  pending: 'معلّق للمراجعة (pending)',
  accepted: 'مقبول (accepted)',
  modified: 'معدّل (modified)',
  skipped: 'تم التخطي (skipped)',
};

function formatBool(val: boolean): string {
  return val ? 'نعم (true)' : 'لا (false)';
}

function formatValue(val: string | number | null | undefined): string {
  if (val === null || val === undefined || val === '') return '—';
  return String(val);
}

function formatArray(arr: readonly string[] | undefined | null): string {
  if (!arr || arr.length === 0) return '[]';
  return arr.join('، ');
}

function triggerBlobDownload(content: string, mimeType: string, filename: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export const LogsAndExportView: React.FC<LogsAndExportViewProps> = ({
  observations,
  systemEvents,
  turns,
  adaptiveTraces,
  adaptiveTracesLoading = false,
  adaptiveTracesError = null,
  onReloadAdaptiveTraces,
  onExportFullBackupJSON,
  supabaseMigrationSql,
  onUpdateObservation,
  onDeleteObservation,
  onDeleteSystemEvent,
  onOpenNewObservationModal,
}) => {
  const [activeTab, setActiveTab] = useState<'teacher' | 'adaptive' | 'system'>('teacher');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editNoteText, setEditNoteText] = useState<string>('');
  const [editResponseType, setEditResponseType] = useState<ResponseType>('كلام');
  const [editSupportLevel, setEditSupportLevel] = useState<SupportLevel>('مستقل');
  const [editInitiationType, setEditInitiationType] = useState<InitiationType>('استجابة بعد التعليمة');
  const [editPartner, setEditPartner] = useState<InteractionPartner>('أسماء');

  const [expandedTraceId, setExpandedTraceId] = useState<string | null>(null);
  const [exportFeedback, setExportFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);
  const [sqlCopyStatus, setSqlCopyStatus] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);
  const [showSqlPreview, setShowSqlPreview] = useState<boolean>(false);

  const startEditing = (obs: ObservationRecord) => {
    setEditingId(obs.observation_id);
    setEditNoteText(obs.note_text);
    setEditResponseType(obs.response_type);
    setEditSupportLevel(obs.support_level);
    setEditInitiationType(obs.initiation_type);
    setEditPartner(obs.interaction_partner);
  };

  const handleSaveEdit = async (observation_id: string) => {
    if (!editNoteText.trim()) return;
    await onUpdateObservation(observation_id, {
      note_text: editNoteText.trim(),
      response_type: editResponseType,
      support_level: editSupportLevel,
      initiation_type: editInitiationType,
      interaction_partner: editPartner,
    });
    setEditingId(null);
  };

  const exportArabicCSV = () => {
    const headers = [
      'معرف السجل',
      'الطفل',
      'الوحدة التعليمية',
      'الخطوة',
      'كيف تفاعل الطفل',
      'المبادرة',
      'مستوى المساعدة',
      'الطرف المتفاعل معه',
      'ملاحظة المعلم',
      'التاريخ والوقت',
    ];

    const escapeCsv = (val: unknown) => {
      const str = val === null || val === undefined ? '' : String(val);
      return `"${str.replace(/"/g, '""')}"`;
    };

    const rows = observations.map((obs) => [
      obs.observation_id,
      obs.child_alias,
      ACTIVITY_LABELS[obs.activity_id] || obs.activity_id,
      `الخطوة ${obs.step_id}`,
      obs.response_type,
      obs.initiation_type,
      obs.support_level,
      obs.interaction_partner,
      obs.note_text,
      new Date(obs.created_at).toLocaleString('ar-MA'),
    ]);

    const obsTurnIds = new Set(observations.map((o) => o.turn_id));
    for (const t of turns) {
      if (!obsTurnIds.has(t.turn_id)) {
        rows.push([
          t.turn_id,
          t.child_alias,
          ACTIVITY_LABELS[t.activity_id] || t.activity_id,
          `الخطوة ${t.step_id}`,
          t.response_type,
          t.initiation_type,
          t.support_level,
          t.interaction_partner,
          `التعليمة: ${t.prompt_text}`,
          new Date(t.created_at).toLocaleString('ar-MA'),
        ]);
      }
    }

    const csvContent =
      '\uFEFF' +
      [headers.map(escapeCsv).join(','), ...rows.map((r) => r.map(escapeCsv).join(','))].join('\r\n');

    triggerBlobDownload(
      csvContent,
      'text/csv;charset=utf-8;',
      `تقرير_أسماء_${new Date().toISOString().slice(0, 10)}.csv`
    );
  };

  const handleExportAdaptiveTracesCSV = () => {
    try {
      const csvContent = buildAdaptiveTracesCsvContent(adaptiveTraces);
      const filename = buildAdaptiveTracesCsvFilename();
      triggerBlobDownload(csvContent, 'text/csv;charset=utf-8;', filename);
      setExportFeedback({
        type: 'success',
        message: `تم تصدير ${adaptiveTraces.length} سجل تكيفي إلى الملف (${filename}) بنجاح بترميز UTF-8 BOM.`,
      });
    } catch {
      setExportFeedback({
        type: 'error',
        message: 'تعذر تصدير السجلات التكيفية إلى CSV. حاول مجدداً.',
      });
    }
  };

  const handleDownloadFullBackupJSON = () => {
    try {
      const jsonContent = onExportFullBackupJSON();
      const filename = buildFullBackupFilename();
      triggerBlobDownload(jsonContent, 'application/json;charset=utf-8;', filename);
      setExportFeedback({
        type: 'success',
        message: `تم تحميل النسخة الاحتياطية الكاملة (${filename}) بنجاح.`,
      });
    } catch {
      setExportFeedback({
        type: 'error',
        message: 'تعذر إنشاء النسخة الاحتياطية الكاملة JSON. حاول مجدداً.',
      });
    }
  };

  const handleCopySqlMigration = async () => {
    const result = await copyTextSafely(supabaseMigrationSql);
    if (result.ok) {
      setSqlCopyStatus({
        type: 'success',
        message:
          'تم نسخ نص SQL Migration إلى الحافظة بنجاح. يمكنك مراجعته وتنفيذه يدوياً داخل لوحة Supabase عند الحاجة.',
      });
    } else {
      setSqlCopyStatus({
        type: 'error',
        message:
          result.errorMessage ||
          'تعذر نسخ SQL Migration تلقائياً. افتح المعاينة أدناه وانسخه يدوياً.',
      });
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-8 space-y-6">
      {/* Top Banner + Research Export Buttons */}
      <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-[#1D3557]">
              التقارير وسجل تفاعل الأطفال (Excel / JSON / Supabase)
            </h1>
            <p className="text-sm text-slate-600 mt-1">
              جميع التفاعلات والملاحظات والسجلات التكيفية البحثية محفوظة وجاهزة للمراجعة والتصدير بترميز يدعم اللغة العربية بالكامل.
            </p>
          </div>

          <button
            type="button"
            onClick={onOpenNewObservationModal}
            className="py-2.5 px-4 rounded-xl border border-[#1D3557] text-[#1D3557] text-sm font-bold hover:bg-[#D8E2DC]/50 calm-transition whitespace-nowrap shrink-0 self-start lg:self-auto"
          >
            + إضافة ملاحظة جديدة
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-100">
          <button
            type="button"
            onClick={exportArabicCSV}
            className="py-3 px-5 rounded-xl bg-emerald-700 text-white text-sm font-bold hover:bg-emerald-800 flex items-center gap-2 shadow-xs calm-transition whitespace-nowrap shrink-0"
          >
            <FileSpreadsheet className="w-4 h-4" />
            <span>تحميل التقرير لبرنامج Excel (CSV)</span>
          </button>

          <button
            type="button"
            onClick={handleExportAdaptiveTracesCSV}
            disabled={adaptiveTracesLoading}
            className="py-3 px-5 rounded-xl bg-[#1D3557] text-white text-sm font-bold hover:bg-[#1D3557]/90 disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-[#1D3557] flex items-center gap-2 shadow-xs calm-transition whitespace-nowrap shrink-0"
          >
            <Download className="w-4 h-4" />
            <span>تصدير السجلات التكيفية CSV</span>
          </button>

          <button
            type="button"
            onClick={handleDownloadFullBackupJSON}
            disabled={adaptiveTracesLoading}
            className="py-3 px-5 rounded-xl bg-[#457B9D] text-white text-sm font-bold hover:bg-[#457B9D]/90 disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-[#457B9D] flex items-center gap-2 shadow-xs calm-transition whitespace-nowrap shrink-0"
          >
            <FileJson className="w-4 h-4" />
            <span>تحميل نسخة احتياطية كاملة JSON</span>
          </button>
        </div>

        {adaptiveTracesLoading && (
          <p
            role="status"
            className="text-xs font-semibold text-amber-900 bg-amber-50 border border-amber-200 px-3.5 py-2 rounded-xl"
          >
            التصدير والنسخ الاحتياطي متاحان بعد اكتمال تحميل السجلات التكيفية لضمان عدم تصدير بيانات ناقصة.
          </p>
        )}

        {exportFeedback && (
          <div
            role={exportFeedback.type === 'error' ? 'alert' : 'status'}
            className={`text-xs sm:text-sm font-bold px-4 py-2.5 rounded-xl border ${
              exportFeedback.type === 'success'
                ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                : 'bg-red-50 border-red-300 text-red-900'
            }`}
          >
            {exportFeedback.message}
          </div>
        )}
      </div>

      {/* Tab Switcher */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setActiveTab('teacher')}
          className={`py-2.5 px-5 rounded-xl text-sm font-bold calm-transition ${
            activeTab === 'teacher'
              ? 'bg-[#1D3557] text-white'
              : 'bg-white text-[#1D3557] border border-slate-200 hover:bg-[#D8E2DC]/40'
          }`}
        >
          جدول تفاعل الأطفال وملاحظات المعلم ({observations.length})
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('adaptive')}
          className={`py-2.5 px-5 rounded-xl text-sm font-bold calm-transition ${
            activeTab === 'adaptive'
              ? 'bg-[#1D3557] text-white'
              : 'bg-white text-[#1D3557] border border-slate-200 hover:bg-[#D8E2DC]/40'
          }`}
        >
          السجلات التكيفية البحثية (Adaptive Traces) ({adaptiveTraces.length})
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('system')}
          className={`py-2.5 px-5 rounded-xl text-sm font-bold calm-transition ${
            activeTab === 'system'
              ? 'bg-[#1D3557] text-white'
              : 'bg-white text-[#1D3557] border border-slate-200 hover:bg-[#D8E2DC]/40'
          }`}
        >
          سجل أحداث النظام والذكاء الاصطناعي ({systemEvents.length})
        </button>
      </div>

      {/* Tab 1: Teacher Observations (Preserved) */}
      {activeTab === 'teacher' && (
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-xs">
          {observations.length === 0 ? (
            <div className="p-12 text-center text-slate-500 text-base">
              لا توجد ملاحظات مسجلة بعد. اضغط على «📝 تسجيل كيف تفاعل الطفل» أثناء النشاط لإضافة أول سجل.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-right text-sm">
                <thead className="bg-[#F7F9F9] border-b border-slate-200 text-xs font-bold text-[#1D3557]">
                  <tr>
                    <th className="py-4 px-4">الطفل</th>
                    <th className="py-4 px-4">النشاط والخطوة</th>
                    <th className="py-4 px-4">كيف تفاعل الطفل</th>
                    <th className="py-4 px-4">مستوى المساعدة</th>
                    <th className="py-4 px-4">ملاحظة المعلم</th>
                    <th className="py-4 px-4">التوقيت</th>
                    <th className="py-4 px-4">تعديل / حذف</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {observations.map((obs) => {
                    const isEditing = editingId === obs.observation_id;
                    return (
                      <tr key={obs.observation_id} className="hover:bg-[#F7F9F9]/70 align-top">
                        <td className="py-4 px-4 font-bold text-base text-[#1D3557] whitespace-nowrap">
                          {obs.child_alias}
                        </td>
                        <td className="py-4 px-4 text-xs text-slate-700 whitespace-nowrap">
                          <div className="font-bold">{ACTIVITY_LABELS[obs.activity_id] || obs.activity_id}</div>
                          <div className="text-slate-500">الخطوة {obs.step_id}</div>
                        </td>
                        <td className="py-4 px-4 whitespace-nowrap">
                          {isEditing ? (
                            <select
                              value={editResponseType}
                              onChange={(e) => setEditResponseType(e.target.value as ResponseType)}
                              className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs"
                            >
                              <option value="كلام">كلام</option>
                              <option value="اختيار صورة">اختيار صورة</option>
                              <option value="إشارة">إشارة</option>
                              <option value="تفاعل مع زميل">تفاعل مع زميل</option>
                              <option value="صمت / انتظار هادئ">صمت / انتظار هادئ</option>
                            </select>
                          ) : (
                            <span className="font-bold text-[#1D3557]">{obs.response_type}</span>
                          )}
                        </td>
                        <td className="py-4 px-4 whitespace-nowrap">
                          {isEditing ? (
                            <select
                              value={editSupportLevel}
                              onChange={(e) => setEditSupportLevel(e.target.value as SupportLevel)}
                              className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs"
                            >
                              <option value="مستقل">مستقل</option>
                              <option value="إعادة">إعادة</option>
                              <option value="تبسيط">تبسيط</option>
                              <option value="خياران بصريان">خياران بصريان</option>
                              <option value="مساعدة بشرية">مساعدة بشرية</option>
                            </select>
                          ) : (
                            <span className="text-xs font-semibold text-[#457B9D]">{obs.support_level}</span>
                          )}
                        </td>
                        <td className="py-4 px-4 max-w-md">
                          {isEditing ? (
                            <textarea
                              rows={2}
                              value={editNoteText}
                              onChange={(e) => setEditNoteText(e.target.value)}
                              className="w-full rounded-lg border border-slate-300 bg-white p-2 text-xs"
                            />
                          ) : (
                            <div>
                              <p className="text-sm text-[#1D3557] leading-relaxed">{obs.note_text}</p>
                              {obs.edit_history && obs.edit_history.length > 0 && (
                                <span className="text-[11px] text-slate-400 block mt-1">
                                  تم التعديل ({obs.edit_history.length} مرات)
                                </span>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="py-4 px-4 text-xs text-slate-500 font-mono-num whitespace-nowrap">
                          {new Date(obs.created_at).toLocaleTimeString('ar-MA', {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </td>
                        <td className="py-4 px-4 whitespace-nowrap">
                          {isEditing ? (
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleSaveEdit(obs.observation_id)}
                                className="p-1.5 rounded-lg bg-emerald-700 text-white hover:bg-emerald-800"
                                title="حفظ"
                              >
                                <Check className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingId(null)}
                                className="p-1.5 rounded-lg border border-slate-300 text-slate-600 hover:bg-slate-100"
                                title="إلغاء"
                              >
                                <X className="w-4 h-4" />
                              </button>
                            </div>
                          ) : (
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => startEditing(obs)}
                                className="p-1.5 rounded-lg border border-slate-200 text-[#1D3557] hover:bg-[#D8E2DC]/50"
                                title="تعديل"
                              >
                                <Edit3 className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => onDeleteObservation(obs.observation_id)}
                                className="p-1.5 rounded-lg border border-red-200 text-red-700 hover:bg-red-50"
                                title="حذف"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Tab 2: Adaptive Traces (Phase 4 — Read-Only Full Research Log) */}
      {activeTab === 'adaptive' && (
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-xs">
          <div className="px-5 py-4 bg-[#F7F9F9] border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm sm:text-base font-bold text-[#1D3557]">
                سجلات AdaptiveTraceRecord البحثية (للقراءة والتصدير فقط)
              </h2>
              <p className="text-xs text-slate-600 mt-0.5">
                تعرض جميع الحقول التقنية والتربوية والبحثية الكاملة لكل محاولة دون تعديل أو حذف للحفاظ على سلامة السجل البحثي.
              </p>
            </div>
            {onReloadAdaptiveTraces && (
              <button
                type="button"
                onClick={onReloadAdaptiveTraces}
                disabled={adaptiveTracesLoading}
                className="py-2 px-3.5 rounded-xl border border-slate-300 bg-white text-[#1D3557] text-xs font-bold hover:bg-slate-50 disabled:opacity-60 flex items-center gap-1.5 calm-transition"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${adaptiveTracesLoading ? 'animate-spin' : ''}`} />
                <span>تحديث السجلات</span>
              </button>
            )}
          </div>

          {adaptiveTracesError && (
            <div
              role="alert"
              className="m-4 p-4 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-sm flex flex-wrap items-center justify-between gap-3"
            >
              <div className="flex items-center gap-2 font-bold">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{adaptiveTracesError}</span>
              </div>
              {onReloadAdaptiveTraces && (
                <button
                  type="button"
                  onClick={onReloadAdaptiveTraces}
                  className="py-1.5 px-3 rounded-lg bg-amber-200/80 hover:bg-amber-200 text-xs font-bold text-amber-950"
                >
                  إعادة المحاولة
                </button>
              )}
            </div>
          )}

          {adaptiveTracesLoading ? (
            <div className="p-12 text-center text-slate-600 text-sm font-medium">
              جاري تحميل السجلات التكيفية البحثية...
            </div>
          ) : adaptiveTraces.length === 0 ? (
            <div className="p-12 text-center text-slate-500 text-base">
              لا توجد سجلات تكيفية بحثية (Adaptive Traces) مسجلة بعد. ستظهر هنا تلقائياً بعد تسجيل أول ملاحظة عبر المحرك التكيفي.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs sm:text-sm">
                <thead className="bg-[#F7F9F9] border-b border-slate-200 text-xs font-bold text-[#1D3557]">
                  <tr>
                    <th className="py-3.5 px-3 whitespace-nowrap">trace_id</th>
                    <th className="py-3.5 px-3 whitespace-nowrap">الطفل (child_id)</th>
                    <th className="py-3.5 px-3 whitespace-nowrap">النشاط / الهدف</th>
                    <th className="py-3.5 px-3 whitespace-nowrap">observed_behavior</th>
                    <th className="py-3.5 px-3 whitespace-nowrap">triggered_rule_id</th>
                    <th className="py-3.5 px-3 whitespace-nowrap">teacher_decision</th>
                    <th className="py-3.5 px-3 whitespace-nowrap">objective_achieved</th>
                    <th className="py-3.5 px-3 whitespace-nowrap">policy_version</th>
                    <th className="py-3.5 px-3 whitespace-nowrap">created_at</th>
                    <th className="py-3.5 px-3 whitespace-nowrap">التفاصيل الكاملة</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {adaptiveTraces.map((trace) => {
                    const isExpanded = expandedTraceId === trace.trace_id;
                    return (
                      <React.Fragment key={trace.trace_id}>
                        <tr className="hover:bg-[#F7F9F9]/70 align-top">
                          <td
                            className="py-3.5 px-3 font-mono-num text-xs font-bold text-[#1D3557] whitespace-nowrap"
                            dir="ltr"
                          >
                            {trace.trace_id}
                          </td>
                          <td className="py-3.5 px-3 whitespace-nowrap">
                            <div className="font-bold text-[#1D3557]">{trace.child_alias}</div>
                            <div className="font-mono-num text-[11px] text-slate-500" dir="ltr">
                              {trace.child_id}
                            </div>
                          </td>
                          <td className="py-3.5 px-3 text-xs whitespace-nowrap">
                            <div className="font-bold text-[#1D3557]">
                              {ACTIVITY_LABELS[trace.activity_id] || trace.activity_id}
                            </div>
                            <div className="text-slate-600">
                              {trace.variation} · الخطوة {trace.step_id}
                            </div>
                            <div className="font-mono-num text-[11px] text-slate-500" dir="ltr">
                              {trace.objective_id}
                            </div>
                          </td>
                          <td className="py-3.5 px-3 text-xs font-semibold text-[#1D3557] whitespace-nowrap">
                            {trace.observed_behavior}
                          </td>
                          <td
                            className="py-3.5 px-3 font-mono-num text-xs text-[#457B9D] font-bold whitespace-nowrap"
                            dir="ltr"
                          >
                            {trace.triggered_rule_id}
                          </td>
                          <td className="py-3.5 px-3 text-xs whitespace-nowrap">
                            <span
                              className={`inline-block px-2 py-0.5 rounded-lg border font-bold ${
                                trace.teacher_decision === 'accepted'
                                  ? 'bg-emerald-50 text-emerald-900 border-emerald-300'
                                  : trace.teacher_decision === 'modified'
                                  ? 'bg-sky-50 text-sky-900 border-sky-300'
                                  : trace.teacher_decision === 'skipped'
                                  ? 'bg-slate-100 text-slate-700 border-slate-300'
                                  : 'bg-amber-50 text-amber-900 border-amber-300'
                              }`}
                            >
                              {TEACHER_DECISION_LABELS[trace.teacher_decision] || trace.teacher_decision}
                            </span>
                          </td>
                          <td className="py-3.5 px-3 text-xs whitespace-nowrap font-bold text-[#1D3557]">
                            {formatBool(trace.objective_achieved)}
                          </td>
                          <td
                            className="py-3.5 px-3 font-mono-num text-[11px] text-slate-700 whitespace-nowrap"
                            dir="ltr"
                          >
                            {trace.policy_version}
                          </td>
                          <td
                            className="py-3.5 px-3 font-mono-num text-[11px] text-slate-500 whitespace-nowrap"
                            dir="ltr"
                          >
                            {trace.created_at}
                          </td>
                          <td className="py-3.5 px-3 whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedTraceId(isExpanded ? null : trace.trace_id)
                              }
                              className="py-1.5 px-3 rounded-lg border border-[#1D3557]/30 text-[#1D3557] hover:bg-[#D8E2DC]/50 text-xs font-bold flex items-center gap-1"
                            >
                              {isExpanded ? (
                                <>
                                  <ChevronUp className="w-3.5 h-3.5" />
                                  <span>إخفاء التفاصيل</span>
                                </>
                              ) : (
                                <>
                                  <ChevronDown className="w-3.5 h-3.5" />
                                  <span>عرض التفاصيل</span>
                                </>
                              )}
                            </button>
                          </td>
                        </tr>

                        {isExpanded && (
                          <tr className="bg-[#F7F9F9]">
                            <td colSpan={10} className="p-5">
                              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                                {/* 1. Identifiers */}
                                <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-1.5">
                                  <h3 className="font-bold text-[#1D3557] border-b border-slate-100 pb-1.5 mb-2">
                                    1. المعرفات
                                  </h3>
                                  <DetailRow label="trace_id" value={trace.trace_id} mono />
                                  <DetailRow label="turn_id" value={trace.turn_id} mono />
                                  <DetailRow label="observation_id" value={trace.observation_id} mono />
                                  <DetailRow label="session_id" value={trace.session_id} mono />
                                  <DetailRow label="child_id" value={trace.child_id} mono />
                                  <DetailRow label="child_alias" value={trace.child_alias} />
                                </div>

                                {/* 2. Activity / Variation / Step / Objective */}
                                <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-1.5">
                                  <h3 className="font-bold text-[#1D3557] border-b border-slate-100 pb-1.5 mb-2">
                                    2. النشاط والسيناريو والخطوة والهدف
                                  </h3>
                                  <DetailRow label="activity_id" value={trace.activity_id} mono />
                                  <DetailRow label="variation" value={trace.variation} />
                                  <DetailRow label="step_id" value={String(trace.step_id)} mono />
                                  <DetailRow label="objective_id" value={trace.objective_id} mono />
                                  <DetailRow label="composite_key" value={trace.composite_key} mono />
                                </div>

                                {/* 3. Research Policy */}
                                <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2 md:col-span-2">
                                  <h3 className="font-bold text-[#1D3557] border-b border-slate-100 pb-1.5">
                                    3. السياسة البحثية
                                  </h3>
                                  <DetailRow label="policy_version" value={trace.policy_version} mono />
                                  <div>
                                    <span className="font-mono-num font-bold text-slate-600 block mb-1" dir="ltr">
                                      policy_snapshot:
                                    </span>
                                    <pre
                                      dir="ltr"
                                      className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-[11px] overflow-x-auto text-left"
                                    >
                                      {JSON.stringify(trace.policy_snapshot, null, 2)}
                                    </pre>
                                  </div>
                                </div>

                                {/* 4. Six Dimensions */}
                                <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-1.5">
                                  <h3 className="font-bold text-[#1D3557] border-b border-slate-100 pb-1.5 mb-2">
                                    4. الأبعاد الستة كاملة
                                  </h3>
                                  <DetailRow label="observed_behavior" value={trace.observed_behavior} />
                                  <DetailRow
                                    label="communication_channels"
                                    value={formatArray(trace.communication_channels)}
                                  />
                                  <DetailRow
                                    label="primary_communication_channel"
                                    value={trace.primary_communication_channel}
                                  />
                                  <DetailRow
                                    label="response_independence"
                                    value={trace.response_independence}
                                  />
                                  <DetailRow
                                    label="support_types"
                                    value={formatArray(trace.support_types)}
                                  />
                                  <DetailRow
                                    label="primary_support_type"
                                    value={trace.primary_support_type}
                                  />
                                  <DetailRow
                                    label="child_requests"
                                    value={formatArray(trace.child_requests)}
                                  />
                                  <DetailRow
                                    label="sensory_context"
                                    value={formatArray(trace.sensory_context)}
                                  />
                                </div>

                                {/* 5. Objective Evidence */}
                                <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2">
                                  <h3 className="font-bold text-[#1D3557] border-b border-slate-100 pb-1.5">
                                    5. أدلة التحقق (evidence_record)
                                  </h3>
                                  <pre
                                    dir="ltr"
                                    className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-[11px] overflow-x-auto text-left"
                                  >
                                    {JSON.stringify(trace.evidence_record, null, 2)}
                                  </pre>
                                </div>

                                {/* 6. Achievement Outcome */}
                                <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-1.5">
                                  <h3 className="font-bold text-[#1D3557] border-b border-slate-100 pb-1.5 mb-2">
                                    6. نتيجة الهدف
                                  </h3>
                                  <DetailRow
                                    label="suggested_objective_achieved"
                                    value={formatBool(trace.suggested_objective_achieved)}
                                  />
                                  <DetailRow
                                    label="objective_achieved"
                                    value={formatBool(trace.objective_achieved)}
                                  />
                                  <DetailRow
                                    label="teacher_overrode_achievement"
                                    value={formatBool(trace.teacher_overrode_achievement)}
                                  />
                                </div>

                                {/* 7. Adaptive Engine Decision */}
                                <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-1.5">
                                  <h3 className="font-bold text-[#1D3557] border-b border-slate-100 pb-1.5 mb-2">
                                    7. القرار التكيفي
                                  </h3>
                                  <DetailRow label="triggered_rule_id" value={trace.triggered_rule_id} mono />
                                  <DetailRow
                                    label="secondary_rule_ids"
                                    value={formatArray(trace.secondary_rule_ids)}
                                    mono
                                  />
                                  <DetailRow
                                    label="recommended_ui_supports"
                                    value={formatArray(trace.recommended_ui_supports)}
                                    mono
                                  />
                                  <DetailRow
                                    label="recommended_linguistic_strategy"
                                    value={formatValue(trace.recommended_linguistic_strategy)}
                                    mono
                                  />
                                  <DetailRow label="rule_based_reason" value={trace.rule_based_reason} />
                                </div>

                                {/* 8. Teacher Decision */}
                                <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-1.5">
                                  <h3 className="font-bold text-[#1D3557] border-b border-slate-100 pb-1.5 mb-2">
                                    8. قرار المعلم
                                  </h3>
                                  <DetailRow
                                    label="teacher_decision"
                                    value={TEACHER_DECISION_LABELS[trace.teacher_decision] || trace.teacher_decision}
                                  />
                                  <DetailRow
                                    label="applied_ui_supports"
                                    value={formatArray(trace.applied_ui_supports)}
                                    mono
                                  />
                                  <DetailRow
                                    label="applied_linguistic_strategy"
                                    value={formatValue(trace.applied_linguistic_strategy)}
                                    mono
                                  />
                                </div>

                                {/* 9. Phrasing */}
                                <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-1.5">
                                  <h3 className="font-bold text-[#1D3557] border-b border-slate-100 pb-1.5 mb-2">
                                    9. الصياغة
                                  </h3>
                                  <DetailRow
                                    label="displayed_prompt_text"
                                    value={trace.displayed_prompt_text}
                                  />
                                  <DetailRow label="prompt_source" value={trace.prompt_source} mono />
                                  <DetailRow
                                    label="linguistic_change_note"
                                    value={formatValue(trace.linguistic_change_note)}
                                  />
                                </div>

                                {/* 10. Linkage */}
                                <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-1.5">
                                  <h3 className="font-bold text-[#1D3557] border-b border-slate-100 pb-1.5 mb-2">
                                    10. العلاقة بالمحاولة السابقة واللاحقة
                                  </h3>
                                  <DetailRow
                                    label="parent_turn_id"
                                    value={formatValue(trace.parent_turn_id)}
                                    mono
                                  />
                                  <DetailRow
                                    label="next_turn_outcome"
                                    value={trace.next_turn_outcome}
                                    mono
                                  />
                                </div>

                                {/* 11. Wait Timings */}
                                <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-1.5">
                                  <h3 className="font-bold text-[#1D3557] border-b border-slate-100 pb-1.5 mb-2">
                                    11. أزمنة الانتظار
                                  </h3>
                                  <DetailRow
                                    label="wait_elapsed_sec"
                                    value={String(trace.wait_elapsed_sec)}
                                    mono
                                  />
                                  <DetailRow
                                    label="reference_wait_time_sec"
                                    value={String(trace.reference_wait_time_sec)}
                                    mono
                                  />
                                </div>

                                {/* 12. Timestamps */}
                                <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-1.5 md:col-span-2">
                                  <h3 className="font-bold text-[#1D3557] border-b border-slate-100 pb-1.5 mb-2">
                                    12. الطوابع الزمنية
                                  </h3>
                                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                    <DetailRow label="created_at" value={trace.created_at} mono />
                                    <DetailRow label="updated_at" value={trace.updated_at} mono />
                                  </div>
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Tab 3: System & AI Events (Preserved) */}
      {activeTab === 'system' && (
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-xs">
          <div className="overflow-x-auto">
            <table className="w-full text-right text-sm">
              <thead className="bg-[#F7F9F9] border-b border-slate-200 text-xs font-bold text-[#1D3557]">
                <tr>
                  <th className="py-3.5 px-4">التوقيت</th>
                  <th className="py-3.5 px-4">نوع الحدث</th>
                  <th className="py-3.5 px-4">حالة الذكاء الاصطناعي</th>
                  <th className="py-3.5 px-4">التفاصيل</th>
                  <th className="py-3.5 px-4">حذف</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {systemEvents.map((evt) => (
                  <tr key={evt.event_id} className="hover:bg-[#F7F9F9]/60">
                    <td className="py-3 px-4 text-xs text-slate-500 font-mono-num whitespace-nowrap">
                      {new Date(evt.created_at).toLocaleTimeString('ar-MA')}
                    </td>
                    <td className="py-3 px-4 font-mono-num text-xs font-bold text-[#1D3557] whitespace-nowrap">
                      {evt.event_type}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-700 whitespace-nowrap">
                      {evt.model_status === 'gemini_verified' && 'توليد Gemini موثق ✨'}
                      {evt.model_status === 'fallback_used' && 'نص احتياطي آمن'}
                      {evt.model_status === 'rejected_by_filter' && 'مرفوض بفلتر الأمان'}
                      {evt.model_status === 'static_used' && 'نص أساسي معتمد'}
                      {evt.model_status === 'system_state' && 'إجراء في الجلسة'}
                    </td>
                    <td className="py-3 px-4 text-xs text-[#1D3557]">{evt.details}</td>
                    <td className="py-3 px-4 text-xs">
                      <button
                        type="button"
                        onClick={() => onDeleteSystemEvent(evt.event_id)}
                        className="text-red-700 hover:underline text-xs"
                      >
                        حذف
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Supabase Setup Section (Copy-Only SQL Migration) */}
      <section className="bg-white rounded-2xl border border-slate-200 p-6 space-y-4 shadow-xs">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#D8E2DC]/60 text-[#1D3557] flex items-center justify-center shrink-0">
              <Database className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-[#1D3557]">
                إعداد قاعدة بيانات Supabase
              </h2>
              <p className="text-sm text-slate-600 mt-0.5">
                هذا القسم مخصّص لنسخ سكربت <span className="font-mono-num font-bold" dir="ltr">SUPABASE_ADAPTIVE_MIGRATION_SQL</span> للمراجعة اليدوية فقط. لا يقوم التطبيق بتنفيذ أي SQL أو تعديل قاعدة بيانات Supabase تلقائياً.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setShowSqlPreview((prev) => !prev)}
              className="py-2.5 px-4 rounded-xl border border-slate-300 text-[#1D3557] text-xs font-bold hover:bg-slate-50 calm-transition whitespace-nowrap"
            >
              {showSqlPreview ? 'إخفاء معاينة SQL' : 'معاينة نص SQL'}
            </button>

            <button
              type="button"
              onClick={handleCopySqlMigration}
              className="py-2.5 px-5 rounded-xl bg-[#1D3557] text-white text-sm font-bold hover:bg-[#1D3557]/90 flex items-center gap-2 calm-transition whitespace-nowrap"
            >
              <Copy className="w-4 h-4" />
              <span>نسخ SQL Migration</span>
            </button>
          </div>
        </div>

        {sqlCopyStatus && (
          <div
            role={sqlCopyStatus.type === 'error' ? 'alert' : 'status'}
            className={`text-xs sm:text-sm font-bold px-4 py-2.5 rounded-xl border ${
              sqlCopyStatus.type === 'success'
                ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                : 'bg-red-50 border-red-300 text-red-900'
            }`}
          >
            {sqlCopyStatus.message}
          </div>
        )}

        {showSqlPreview && (
          <pre
            dir="ltr"
            className="bg-slate-50 border border-slate-200 rounded-xl p-4 text-[11px] leading-relaxed overflow-x-auto max-h-96 text-left text-slate-800 select-all"
          >
            {supabaseMigrationSql}
          </pre>
        )}
      </section>
    </div>
  );
};

interface DetailRowProps {
  label: string;
  value: string;
  mono?: boolean;
}

const DetailRow: React.FC<DetailRowProps> = ({ label, value, mono = false }) => (
  <div className="flex flex-col sm:flex-row sm:items-start gap-1 sm:gap-2">
    <span className="font-mono-num font-bold text-slate-600 shrink-0" dir="ltr">
      {label}:
    </span>
    <span
      className={`text-[#1D3557] break-words ${mono ? 'font-mono-num' : ''}`}
      dir={mono ? 'ltr' : 'auto'}
    >
      {value}
    </span>
  </div>
);

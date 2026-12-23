import { AdaptiveTraceRecord } from '../types';

/**
 * Exact technical column ordering preserving EVERY field of `AdaptiveTraceRecord`
 * (all 42 fields) for reproducible research export.
 */
export const ADAPTIVE_TRACE_CSV_COLUMNS: readonly (keyof AdaptiveTraceRecord)[] = [
  // 1. Identifiers
  'trace_id',
  'turn_id',
  'observation_id',
  'session_id',
  'child_id',
  'child_alias',
  // 2. Activity / Variation / Step / Objective
  'activity_id',
  'variation',
  'step_id',
  'objective_id',
  'composite_key',
  // 3. Research Policy
  'policy_version',
  'policy_snapshot',
  // 4. Six Dimensions
  'observed_behavior',
  'communication_channels',
  'primary_communication_channel',
  'response_independence',
  'support_types',
  'primary_support_type',
  'child_requests',
  'sensory_context',
  // 5. Objective Evidence
  'evidence_record',
  // 6. Achievement Outcome
  'suggested_objective_achieved',
  'objective_achieved',
  'teacher_overrode_achievement',
  // 7. Adaptive Engine Decision
  'triggered_rule_id',
  'secondary_rule_ids',
  'recommended_ui_supports',
  'recommended_linguistic_strategy',
  'rule_based_reason',
  // 8. Teacher Decision
  'teacher_decision',
  'applied_ui_supports',
  'applied_linguistic_strategy',
  // 9. Prompt Phrasing
  'displayed_prompt_text',
  'prompt_source',
  'linguistic_change_note',
  // 10. Linkage (Previous / Next Turn)
  'parent_turn_id',
  'next_turn_outcome',
  // 11. Wait Timings
  'wait_elapsed_sec',
  'reference_wait_time_sec',
  // 12. Timestamps
  'created_at',
  'updated_at',
] as const;

/**
 * Serializes any single cell value safely for RFC-4180 CSV (Excel compatible):
 * - `null` / `undefined` -> `""`
 * - Arrays / nested objects (e.g. `policy_snapshot`, `evidence_record`) -> `JSON.stringify(value)`
 * - Double quotes escaped as `""` and wrapped in quotes to preserve commas, quotes, and newlines.
 */
export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) {
    return '""';
  }
  const raw =
    typeof value === 'object' ? JSON.stringify(value) : String(value);
  return `"${raw.replace(/"/g, '""')}"`;
}

/**
 * Builds a complete UTF-8 BOM CSV string containing all `AdaptiveTraceRecord` fields
 * without mutating the source records array or objects.
 */
export function buildAdaptiveTracesCsvContent(
  traces: readonly AdaptiveTraceRecord[]
): string {
  const headerLine = ADAPTIVE_TRACE_CSV_COLUMNS.map((col) =>
    escapeCsvCell(col)
  ).join(',');

  const dataLines = traces.map((trace) =>
    ADAPTIVE_TRACE_CSV_COLUMNS.map((col) => escapeCsvCell(trace[col])).join(',')
  );

  return '\uFEFF' + [headerLine, ...dataLines].join('\r\n');
}

/**
 * Generates a clear date-stamped filename for the Adaptive Traces CSV export.
 */
export function buildAdaptiveTracesCsvFilename(date: Date = new Date()): string {
  const stamp = date.toISOString().slice(0, 10);
  return `asmae_adaptive_traces_${stamp}.csv`;
}

/**
 * Generates a clear date-stamped filename for the full JSON backup export.
 */
export function buildFullBackupFilename(date: Date = new Date()): string {
  const stamp = date.toISOString().slice(0, 10);
  return `asmae_full_backup_${stamp}.json`;
}

/**
 * Safely copies plain text (e.g. SQL Migration script for manual review) to clipboard
 * without executing any SQL or making network calls.
 * Falls back to a temporary textarea + `execCommand('copy')` when Clipboard API is unavailable.
 */
export async function copyTextSafely(
  text: string
): Promise<{ ok: boolean; errorMessage?: string }> {
  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === 'function'
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return { ok: true };
    } catch {
      // Fall through to legacy textarea fallback (common inside restricted iframes)
    }
  }

  if (typeof document !== 'undefined' && document.body) {
    let textarea: HTMLTextAreaElement | null = null;
    try {
      textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', 'true');
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      textarea.style.pointerEvents = 'none';
      textarea.style.top = '-9999px';
      document.body.appendChild(textarea);
      textarea.select();
      textarea.setSelectionRange(0, textarea.value.length);
      const copied = document.execCommand('copy');
      if (copied) {
        return { ok: true };
      }
      return {
        ok: false,
        errorMessage:
          'تعذر النسخ التلقائي إلى الحافظة. يمكنك تحديد نص SQL أدناه ونسخه يدوياً.',
      };
    } catch {
      return {
        ok: false,
        errorMessage:
          'تعذر الوصول إلى الحافظة في هذا المتصفح. يمكنك تحديد نص SQL أدناه ونسخه يدوياً.',
      };
    } finally {
      if (textarea && textarea.parentNode) {
        textarea.parentNode.removeChild(textarea);
      }
    }
  }

  return {
    ok: false,
    errorMessage:
      'واجهة الحافظة غير متاحة حالياً. يمكنك عرض نص SQL أدناه ونسخه يدوياً.',
  };
}

import { createClient, SupabaseClient } from '@supabase/supabase-js';
import {
  ActivityId,
  AdaptivePolicyConfig,
  AdaptiveTraceFilter,
  AdaptiveTraceRecord,
  ChildProfile,
  NextTurnOutcome,
  ObservationRecord,
  SessionRecord,
  SyncErrorCategory,
  SyncQueueItem,
  SyncQueueStatus,
  SyncTableName,
  SystemEventRecord,
  TurnRecord,
} from '../types';
import {
  buildCompositeObjectiveKey,
  computePolicyVersion,
  DEFAULT_ADAPTIVE_POLICY,
  getObjectiveHistory,
} from './adaptiveEngine';
import { validateAdaptivePolicyInput } from './policySettingsService';

export const SUPABASE_URL = 'https://qanbhanwdjymmgncyqya.supabase.co';
export const SUPABASE_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InFhbmJoYW53ZGp5bW1nbmN5cXlhIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTQxNDYyMTQsImV4cCI6MjEwOTcyMjIxNH0.qoR02UJJkHskOiEtDVbfUDqvrzXKTeTnFM2XyuoX1AM';

export const supabase: SupabaseClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: {
    persistSession: false,
  },
});

export const STORAGE_KEYS = {
  children: 'asmae_db_children_v1',
  sessions: 'asmae_db_sessions_v1',
  turns: 'asmae_db_turns_v1',
  observations: 'asmae_db_observations_v1',
  system_events: 'asmae_db_system_events_v1',
  adaptive_traces: 'asmae_db_adaptive_traces_v1',
  policy_config: 'asmae_db_policy_config_v1',
  sync_queue: 'asmae_db_sync_queue_v1',
} as const;

export const TABLE_PRIMARY_KEYS: Record<SyncTableName, string> = {
  children: 'child_id',
  sessions: 'session_id',
  turns: 'turn_id',
  observations: 'observation_id',
  system_events: 'event_id',
  adaptive_traces: 'trace_id',
};

export const SUPABASE_ADAPTIVE_MIGRATION_SQL = `-- ASMAE SCHOOL (v2.2) — Phase 2-A Idempotent Supabase SQL Migration
BEGIN;

CREATE TABLE IF NOT EXISTS public.adaptive_traces (
  trace_id TEXT PRIMARY KEY,
  turn_id TEXT NOT NULL,
  observation_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  child_id TEXT NOT NULL,
  child_alias TEXT NOT NULL,
  activity_id TEXT NOT NULL,
  variation TEXT NOT NULL,
  step_id INTEGER NOT NULL,
  objective_id TEXT NOT NULL,
  composite_key TEXT NOT NULL,
  policy_version TEXT NOT NULL DEFAULT 'POLICY-v1.0-DEFAULT',
  policy_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  observed_behavior TEXT NOT NULL,
  communication_channels JSONB NOT NULL DEFAULT '[]'::jsonb,
  primary_communication_channel TEXT NOT NULL,
  response_independence TEXT NOT NULL,
  support_types JSONB NOT NULL DEFAULT '[]'::jsonb,
  primary_support_type TEXT NOT NULL,
  child_requests JSONB NOT NULL DEFAULT '[]'::jsonb,
  sensory_context JSONB NOT NULL DEFAULT '[]'::jsonb,
  evidence_record JSONB NOT NULL DEFAULT '{}'::jsonb,
  suggested_objective_achieved BOOLEAN NOT NULL DEFAULT false,
  objective_achieved BOOLEAN NOT NULL DEFAULT false,
  teacher_overrode_achievement BOOLEAN NOT NULL DEFAULT false,
  triggered_rule_id TEXT NOT NULL,
  secondary_rule_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  recommended_ui_supports JSONB NOT NULL DEFAULT '[]'::jsonb,
  recommended_linguistic_strategy TEXT,
  rule_based_reason TEXT NOT NULL,
  teacher_decision TEXT NOT NULL DEFAULT 'pending',
  applied_ui_supports JSONB NOT NULL DEFAULT '[]'::jsonb,
  applied_linguistic_strategy TEXT,
  displayed_prompt_text TEXT NOT NULL,
  prompt_source TEXT NOT NULL,
  linguistic_change_note TEXT,
  parent_turn_id TEXT,
  next_turn_outcome TEXT NOT NULL DEFAULT 'pending',
  wait_elapsed_sec INTEGER NOT NULL DEFAULT 0,
  reference_wait_time_sec INTEGER NOT NULL DEFAULT 10,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.adaptive_traces
  ADD COLUMN IF NOT EXISTS secondary_rule_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS policy_version TEXT NOT NULL DEFAULT 'POLICY-v1.0-DEFAULT',
  ADD COLUMN IF NOT EXISTS policy_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS parent_turn_id TEXT,
  ADD COLUMN IF NOT EXISTS next_turn_outcome TEXT NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS teacher_overrode_achievement BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE public.sessions
  ADD COLUMN IF NOT EXISTS policy_version TEXT DEFAULT 'POLICY-v1.0-DEFAULT',
  ADD COLUMN IF NOT EXISTS policy_snapshot JSONB DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS idx_adaptive_traces_child_id ON public.adaptive_traces (child_id);
CREATE INDEX IF NOT EXISTS idx_adaptive_traces_objective_id ON public.adaptive_traces (objective_id);
CREATE INDEX IF NOT EXISTS idx_adaptive_traces_composite_key ON public.adaptive_traces (composite_key);
CREATE INDEX IF NOT EXISTS idx_adaptive_traces_session_id ON public.adaptive_traces (session_id);
CREATE INDEX IF NOT EXISTS idx_adaptive_traces_turn_id ON public.adaptive_traces (turn_id);
CREATE INDEX IF NOT EXISTS idx_adaptive_traces_parent_turn_id ON public.adaptive_traces (parent_turn_id);
CREATE INDEX IF NOT EXISTS idx_adaptive_traces_child_objective ON public.adaptive_traces (child_id, objective_id, created_at DESC);

COMMIT;`;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

class MemoryFallbackStorage implements StorageLike {
  private map = new Map<string, string>();
  public getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  public setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  public removeItem(key: string): void {
    this.map.delete(key);
  }
}

const defaultMemoryStorage = new MemoryFallbackStorage();

function getDefaultStorage(): StorageLike {
  if (typeof localStorage !== 'undefined' && localStorage !== null) {
    return localStorage;
  }
  return defaultMemoryStorage;
}

export interface ClassifiedSupabaseError {
  category: SyncErrorCategory;
  status: SyncQueueStatus;
  code: string;
  message: string;
  missingColumnName?: string;
}

/**
 * Classifies Supabase / PostgREST / Fetch errors into 4 distinct categories:
 * 1. 'network_offline' -> status: 'pending_retry'
 * 2. 'missing_table'   -> status: 'blocked_missing_table'
 * 3. 'missing_column'  -> status: 'blocked_missing_column'
 * 4. 'schema_or_data_error' -> status: 'blocked_schema_or_data'
 */
export function classifySupabaseError(err: unknown): ClassifiedSupabaseError {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      category: 'network_offline',
      status: 'pending_retry',
      code: 'OFFLINE',
      message: 'الجهاز غير متصل بالإنترنت.',
    };
  }

  const errObj = (typeof err === 'object' && err !== null ? err : {}) as Record<
    string,
    unknown
  >;
  const rawCode = typeof errObj.code === 'string' ? errObj.code.trim() : '';
  const rawMessage =
    typeof errObj.message === 'string'
      ? errObj.message
      : err instanceof Error
      ? err.message
      : String(err ?? 'Unknown database error');
  const rawDetails = typeof errObj.details === 'string' ? errObj.details : '';
  const combinedText = `${rawCode} ${rawMessage} ${rawDetails}`;

  // 1. Network / Connectivity / DNS / Timeout errors
  const isNetworkError =
    /Failed to fetch|NetworkError|AbortError|ERR_NAME_NOT_RESOLVED|Failed to parse URL|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|fetch failed|Load failed/i.test(
      combinedText
    );
  if (isNetworkError) {
    return {
      category: 'network_offline',
      status: 'pending_retry',
      code: rawCode || 'NETWORK_ERROR',
      message: rawMessage,
    };
  }

  // 2. Missing Table in Supabase (e.g. `adaptive_traces` before running SQL migration)
  const isMissingTable =
    rawCode === '42P01' ||
    rawCode === 'PGRST205' ||
    /relation ["']?[\w.]+["']? does not exist/i.test(combinedText) ||
    /Could not find the table ["']?[\w.]+["']? in the schema cache/i.test(combinedText);
  if (isMissingTable) {
    return {
      category: 'missing_table',
      status: 'blocked_missing_table',
      code: rawCode || '42P01',
      message: rawMessage,
    };
  }

  // 3. Missing Column in Supabase (e.g. `policy_version` on `sessions` before migration)
  const missingColMatch =
    combinedText.match(/Could not find the ['"]([^'"]+)['"] column/i) ||
    combinedText.match(/column ["']?([a-zA-Z0-9_]+)["']? .*does not exist/i);
  const isMissingColumn =
    rawCode === 'PGRST204' || rawCode === '42703' || Boolean(missingColMatch);
  if (isMissingColumn) {
    return {
      category: 'missing_column',
      status: 'blocked_missing_column',
      code: rawCode || 'PGRST204',
      message: rawMessage,
      missingColumnName: missingColMatch?.[1],
    };
  }

  // 4. Schema or Data error (type mismatch, constraint violation, RLS policy rejection, etc.)
  return {
    category: 'schema_or_data_error',
    status: 'blocked_schema_or_data',
    code: rawCode || 'SCHEMA_OR_DATA_ERROR',
    message: rawMessage,
  };
}

/**
 * Strips extended local fields from `TurnRecord` when sending to legacy `turns` cloud table,
 * ensuring cloud `turns` inserts never fail if the legacy table has only its original columns.
 */
export function toBaseCloudTurnPayload(turn: TurnRecord): Record<string, unknown> {
  return {
    turn_id: turn.turn_id,
    session_id: turn.session_id,
    child_id: turn.child_id,
    child_alias: turn.child_alias,
    activity_id: turn.activity_id,
    variation: turn.variation,
    step_id: turn.step_id,
    prompt_text: turn.prompt_text,
    prompt_source: turn.prompt_source,
    response_type: turn.response_type,
    initiation_type: turn.initiation_type,
    support_level: turn.support_level,
    interaction_partner: turn.interaction_partner,
    peer_cooperation: turn.peer_cooperation,
    selected_card_label: turn.selected_card_label ?? null,
    wait_elapsed_sec: turn.wait_elapsed_sec,
    recorded_by: turn.recorded_by,
    created_at: turn.created_at,
  };
}

/**
 * Strips extended local fields from `ObservationRecord` when sending to legacy `observations` cloud table,
 * strictly keeping `edit_history` for human observation edits only.
 */
export function toBaseCloudObservationPayload(
  obs: ObservationRecord
): Record<string, unknown> {
  return {
    observation_id: obs.observation_id,
    session_id: obs.session_id,
    turn_id: obs.turn_id,
    child_id: obs.child_id,
    child_alias: obs.child_alias,
    activity_id: obs.activity_id,
    step_id: obs.step_id,
    response_type: obs.response_type,
    initiation_type: obs.initiation_type,
    support_level: obs.support_level,
    interaction_partner: obs.interaction_partner,
    peer_cooperation: obs.peer_cooperation ?? null,
    note_text: obs.note_text,
    source: obs.source,
    recorded_by: obs.recorded_by,
    edit_history: Array.isArray(obs.edit_history) ? obs.edit_history : [],
    created_at: obs.created_at,
    updated_at: obs.updated_at,
  };
}

/**
 * Derives `NextTurnOutcome` for a parent trace when a follow-up turn is recorded.
 */
export function deriveOutcomeFromChildTrace(
  trace: Pick<
    AdaptiveTraceRecord,
    'objective_achieved' | 'observed_behavior' | 'child_requests' | 'evidence_record'
  >
): NextTurnOutcome {
  if (trace.objective_achieved) {
    return 'improved_achieved';
  }
  if (
    trace.observed_behavior === 'رفض النشاط' ||
    (Array.isArray(trace.child_requests) &&
      trace.child_requests.includes('طلب الاستراحة'))
  ) {
    return 'paused_or_skipped';
  }
  const hasAnyEvidence = Object.values(trace.evidence_record || {}).some(
    (v) => v === true
  );
  if (trace.observed_behavior === 'محاولة جزئية' || hasAnyEvidence) {
    return 'partial_progress';
  }
  return 'no_change';
}

const INITIAL_CHILDREN: ChildProfile[] = [
  {
    child_id: 'CH-101',
    alias: 'نجم 1',
    avatar_symbol: '🌟',
    age_band: '6-8',
    communication_mode: 'بصري / بطاقات',
    language_level: 1,
    wait_time: 10,
    preferences: {
      sensory_notes: 'يفضل الهدوء التام والصوت المنخفض، يستجيب جيداً للبطاقات الواضحة.',
      calm_reinforcer: 'نجمة ذهبية هادئة وعبارة أحسنت',
      avoid_triggers: 'الأصوات المفاجئة أو الإلحاح السريع في السؤال',
      preferred_modality: 'بطاقات بصرية + إشارة',
    },
    created_at: new Date(Date.now() - 86400000 * 3).toISOString(),
  },
  {
    child_id: 'CH-102',
    alias: 'غصن 2',
    avatar_symbol: '🌿',
    age_band: '9-10',
    communication_mode: 'لفظي',
    language_level: 2,
    wait_time: 8,
    preferences: {
      sensory_notes: 'يحب الترتيب الواضح ومعرفة متى يأتي دوره في المجموعة.',
      calm_reinforcer: 'الثناء اللفظي الهادئ',
      avoid_triggers: 'تغيير الترتيب دون تمهيد مسبق',
      preferred_modality: 'لفظي + بصري',
    },
    created_at: new Date(Date.now() - 86400000 * 3).toISOString(),
  },
  {
    child_id: 'CH-103',
    alias: 'موجة 3',
    avatar_symbol: '🌊',
    age_band: '11-12',
    communication_mode: 'متنوع',
    language_level: 3,
    wait_time: 12,
    preferences: {
      sensory_notes: 'يستمتع بمساعدة زملائه في المهام المشتركة ويحتاج جملتين هادئتين.',
      calm_reinforcer: 'ابتسامة هادئة ورمز الموجة',
      avoid_triggers: 'تكرار السؤال بسرعة قبل انتهاء وقت الانتظار',
      preferred_modality: 'تفاعل تعاوني مع زميل',
    },
    created_at: new Date(Date.now() - 86400000 * 2).toISOString(),
  },
];

const INITIAL_OBSERVATIONS: ObservationRecord[] = [
  {
    observation_id: 'OBS-901',
    session_id: 'SES-801',
    turn_id: 'TRN-701',
    child_id: 'CH-101',
    child_alias: '🌟 نجم 1',
    activity_id: 'greeting',
    step_id: 2,
    response_type: 'اختيار صورة',
    initiation_type: 'استجابة بعد التعليمة',
    support_level: 'مستقل',
    interaction_partner: 'أسماء',
    peer_cooperation: null,
    note_text: 'اختار بطاقة (السلام عليكم) بهدوء بعد 6 ثوانٍ من سماع التعليمة مع ابتسامة.',
    source: 'teacher',
    recorded_by: 'teacher',
    edit_history: [],
    created_at: new Date(Date.now() - 3600000 * 5).toISOString(),
    updated_at: new Date(Date.now() - 3600000 * 5).toISOString(),
  },
  {
    observation_id: 'OBS-902',
    session_id: 'SES-801',
    turn_id: 'TRN-702',
    child_id: 'CH-102',
    child_alias: '🌿 غصن 2',
    activity_id: 'greeting',
    step_id: 3,
    response_type: 'تفاعل مع زميل',
    initiation_type: 'مبادرة ذاتية',
    support_level: 'مستقل',
    interaction_partner: 'زميل فعلي',
    peer_cooperation: true,
    note_text: 'بادر بإلقاء التحية والتلويح لزميله (نجم 1) الجالس بجانبه دون الحاجة لتلميح إضافي.',
    source: 'teacher',
    recorded_by: 'teacher',
    edit_history: [],
    created_at: new Date(Date.now() - 3600000 * 4).toISOString(),
    updated_at: new Date(Date.now() - 3600000 * 4).toISOString(),
  },
];

const INITIAL_SYSTEM_EVENTS: SystemEventRecord[] = [
  {
    event_id: 'EVT-501',
    session_id: 'SES-801',
    activity_id: 'greeting',
    step_id: 1,
    event_type: 'SESSION_START',
    model_status: 'static_used',
    details: 'بدء جلسة الوحدة الأولى: التحية (تحية الصباح) بمشاركة 4 أطفال.',
    source: 'system',
    created_at: new Date(Date.now() - 3600000 * 5.2).toISOString(),
  },
  {
    event_id: 'EVT-502',
    session_id: 'SES-801',
    activity_id: 'greeting',
    step_id: 2,
    event_type: 'PROMPT_SIMPLIFY',
    model_status: 'gemini_verified',
    details: 'تبسيط لغوي للمستوى 1: "اختر بطاقة التحية." (اجتاز فلتر الأمان بنجاح - 3 كلمات).',
    source: 'system',
    created_at: new Date(Date.now() - 3600000 * 5.1).toISOString(),
  },
];

export interface DualSyncDatabaseOptions {
  client?: SupabaseClient;
  storage?: StorageLike;
}

export class DualSyncDatabase {
  private client: SupabaseClient;
  private storage: StorageLike;
  private isSupabaseOnline = false;
  private listeners: Array<(online: boolean, pendingCount: number) => void> = [];

  constructor(options?: DualSyncDatabaseOptions) {
    this.client = options?.client ?? supabase;
    this.storage = options?.storage ?? getDefaultStorage();

    // Ensure initial seed exists in storage
    this.readLocal(STORAGE_KEYS.children, INITIAL_CHILDREN);
    this.readLocal(STORAGE_KEYS.sessions, []);
    this.readLocal(STORAGE_KEYS.turns, []);
    this.readLocal(STORAGE_KEYS.observations, INITIAL_OBSERVATIONS);
    this.readLocal(STORAGE_KEYS.system_events, INITIAL_SYSTEM_EVENTS);
    this.readLocal(STORAGE_KEYS.adaptive_traces, []);
    this.getPolicyConfig();

    if (typeof window !== 'undefined' && !options?.storage) {
      window.addEventListener('online', () => {
        this.checkConnectionAndSync();
      });
      window.addEventListener('offline', () => {
        this.setOnlineStatus(false);
      });
    }
  }

  private readLocal<T>(key: string, fallback: T[]): T[] {
    try {
      const raw = this.storage.getItem(key);
      if (!raw) {
        this.storage.setItem(key, JSON.stringify(fallback));
        return fallback;
      }
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : fallback;
    } catch {
      return fallback;
    }
  }

  private writeLocal<T>(key: string, data: T[]): void {
    try {
      this.storage.setItem(key, JSON.stringify(data));
    } catch (e) {
      console.error('Local storage write error:', e);
    }
  }

  public subscribeStatus(
    cb: (online: boolean, pendingCount: number) => void
  ): () => void {
    this.listeners.push(cb);
    cb(this.isSupabaseOnline, this.getPendingQueue().length);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== cb);
    };
  }

  private notifyListeners() {
    const count = this.getPendingQueue().length;
    for (const listener of this.listeners) {
      listener(this.isSupabaseOnline, count);
    }
  }

  private setOnlineStatus(status: boolean) {
    this.isSupabaseOnline = status;
    this.notifyListeners();
  }

  public getSyncQueue(): SyncQueueItem[] {
    return this.getPendingQueue();
  }

  private getPendingQueue(): SyncQueueItem[] {
    return this.readLocal<SyncQueueItem>(STORAGE_KEYS.sync_queue, []);
  }

  private enqueueSync(
    item: {
      table: SyncTableName;
      action: 'upsert' | 'delete';
      payload: Record<string, unknown>;
      primaryKey?: string;
    },
    errorInfo?: ClassifiedSupabaseError
  ): SyncQueueItem {
    const queue = this.getPendingQueue();
    const pkField = item.primaryKey || TABLE_PRIMARY_KEYS[item.table];
    const recordId =
      pkField && typeof item.payload[pkField] === 'string'
        ? (item.payload[pkField] as string)
        : undefined;

    const status: SyncQueueStatus = errorInfo?.status ?? 'pending_retry';
    const now = new Date().toISOString();

    // Prevent duplicate queue entries for the same table + action + recordId
    const existingIdx = recordId
      ? queue.findIndex(
          (q) =>
            q.table === item.table &&
            q.action === item.action &&
            (q.recordId === recordId ||
              (pkField && q.payload[pkField] === recordId))
        )
      : -1;

    if (existingIdx >= 0) {
      const existing = queue[existingIdx];
      const updatedItem: SyncQueueItem = {
        ...existing,
        payload: item.payload,
        primaryKey: pkField,
        recordId,
        status,
        retryCount: (existing.retryCount || 0) + (errorInfo ? 1 : 0),
        lastErrorCategory: errorInfo?.category ?? existing.lastErrorCategory ?? null,
        lastErrorCode: errorInfo?.code ?? existing.lastErrorCode ?? null,
        lastErrorMessage: errorInfo?.message ?? existing.lastErrorMessage ?? null,
        lastAttemptAt: now,
      };
      queue[existingIdx] = updatedItem;
      this.writeLocal(STORAGE_KEYS.sync_queue, queue);
      this.notifyListeners();
      return updatedItem;
    }

    const newItem: SyncQueueItem = {
      id: `SYNC-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      table: item.table,
      action: item.action,
      payload: item.payload,
      primaryKey: pkField,
      recordId,
      timestamp: now,
      retryCount: errorInfo ? 1 : 0,
      status,
      lastErrorCategory: errorInfo?.category ?? null,
      lastErrorCode: errorInfo?.code ?? null,
      lastErrorMessage: errorInfo?.message ?? null,
      lastAttemptAt: errorInfo ? now : null,
    };

    queue.push(newItem);
    this.writeLocal(STORAGE_KEYS.sync_queue, queue);
    this.notifyListeners();
    return newItem;
  }

  public async checkConnectionAndSync(): Promise<boolean> {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.setOnlineStatus(false);
      return false;
    }

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3500);

      const { error } = await this.client
        .from('children')
        .select('child_id')
        .limit(1)
        .abortSignal(controller.signal);

      clearTimeout(timeout);

      if (error) {
        const classified = classifySupabaseError(error);
        if (classified.category === 'network_offline') {
          this.setOnlineStatus(false);
          return false;
        }
      }

      this.setOnlineStatus(true);
      await this.flushSyncQueue();
      return true;
    } catch {
      this.setOnlineStatus(false);
      return false;
    }
  }

  /**
   * Flushes pending items in `sync_queue` to Supabase.
   * - Never silently deletes failed items.
   * - Differentiates between network_offline, missing_table, missing_column, and schema_or_data_error.
   * - Items blocked by permanent schema/table issues (`status !== 'pending_retry'`) are NOT re-tried in an infinite loop
   *   unless `options.forceRetryBlocked === true` (e.g. when the researcher clicks "إعادة المحاولة بعد تحديث المخطط").
   */
  public async flushSyncQueue(options?: {
    forceRetryBlocked?: boolean;
  }): Promise<SyncQueueItem[]> {
    const queue = this.getPendingQueue();
    if (queue.length === 0) return [];

    const forceRetry = options?.forceRetryBlocked === true;
    const remaining: SyncQueueItem[] = [];

    for (const item of queue) {
      const currentStatus = item.status || 'pending_retry';

      // Avoid infinite retry loops on schema/table errors unless explicitly requested
      if (currentStatus !== 'pending_retry' && !forceRetry) {
        remaining.push(item);
        continue;
      }

      const now = new Date().toISOString();

      try {
        let syncError: unknown = null;

        if (item.action === 'upsert') {
          const pkField = item.primaryKey || TABLE_PRIMARY_KEYS[item.table];
          const { error } = await this.client
            .from(item.table)
            .upsert(item.payload, { onConflict: pkField });
          syncError = error;
        } else if (item.action === 'delete') {
          const pkField = item.primaryKey || TABLE_PRIMARY_KEYS[item.table];
          const pkValue = item.payload[pkField];
          const { error } = await this.client
            .from(item.table)
            .delete()
            .eq(pkField, pkValue);
          syncError = error;
        }

        if (syncError) {
          const classified = classifySupabaseError(syncError);
          if (classified.category === 'network_offline') {
            this.isSupabaseOnline = false;
          }
          remaining.push({
            ...item,
            retryCount: (item.retryCount || 0) + 1,
            status: classified.status,
            lastErrorCategory: classified.category,
            lastErrorCode: classified.code,
            lastErrorMessage: classified.message,
            lastAttemptAt: now,
          });
        } else {
          this.isSupabaseOnline = true;
        }
      } catch (err) {
        const classified = classifySupabaseError(err);
        if (classified.category === 'network_offline') {
          this.isSupabaseOnline = false;
        }
        remaining.push({
          ...item,
          retryCount: (item.retryCount || 0) + 1,
          status: classified.status,
          lastErrorCategory: classified.category,
          lastErrorCode: classified.code,
          lastErrorMessage: classified.message,
          lastAttemptAt: now,
        });
      }
    }

    this.writeLocal(STORAGE_KEYS.sync_queue, remaining);
    this.notifyListeners();
    return remaining;
  }

  /**
   * Explicitly retries all items in `sync_queue` (including items previously blocked by missing_table or missing_column)
   * after the database migration or issue has been resolved.
   */
  public async retryBlockedSyncQueue(): Promise<SyncQueueItem[]> {
    const queue = this.getPendingQueue().map((item) => ({
      ...item,
      status: 'pending_retry' as SyncQueueStatus,
    }));
    this.writeLocal(STORAGE_KEYS.sync_queue, queue);
    return this.flushSyncQueue({ forceRetryBlocked: true });
  }

  // ==================== POLICY CONFIGURATION ====================
  private repairPolicyConfigToDefault(): AdaptivePolicyConfig {
    const fallback: AdaptivePolicyConfig = { ...DEFAULT_ADAPTIVE_POLICY };
    try {
      this.storage.setItem(
        STORAGE_KEYS.policy_config,
        JSON.stringify(fallback)
      );
    } catch {
      // Ignore storage write errors during safe fallback repair
    }
    return fallback;
  }

  public getPolicyConfig(): AdaptivePolicyConfig {
    try {
      const raw = this.storage.getItem(STORAGE_KEYS.policy_config);
      if (!raw) {
        return this.repairPolicyConfigToDefault();
      }
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return this.repairPolicyConfigToDefault();
      }
      const parsedRecord = parsed as Record<string, unknown>;
      const merged = {
        ...DEFAULT_ADAPTIVE_POLICY,
        ...parsedRecord,
      };
      const validation = validateAdaptivePolicyInput(merged);
      if (!validation.valid || !validation.sanitized) {
        return this.repairPolicyConfigToDefault();
      }
      const normalized: AdaptivePolicyConfig = {
        policy_version: '',
        updated_at:
          typeof parsedRecord.updated_at === 'string' &&
          parsedRecord.updated_at.trim().length > 0
            ? parsedRecord.updated_at
            : DEFAULT_ADAPTIVE_POLICY.updated_at,
        ...validation.sanitized,
      };
      normalized.policy_version = computePolicyVersion(normalized);
      return normalized;
    } catch {
      return this.repairPolicyConfigToDefault();
    }
  }

  public savePolicyConfig(
    config: Omit<AdaptivePolicyConfig, 'policy_version'> | AdaptivePolicyConfig
  ): AdaptivePolicyConfig {
    if (!config || typeof config !== 'object' || Array.isArray(config)) {
      throw new Error('إعدادات السياسة التربوية غير صالحة: يجب تمرير كائن إعدادات صحيح.');
    }
    const configRecord = config as Record<string, unknown>;
    const merged = {
      ...DEFAULT_ADAPTIVE_POLICY,
      ...configRecord,
    };
    const validation = validateAdaptivePolicyInput(merged);
    if (!validation.valid || !validation.sanitized) {
      throw new Error(
        `فشل حفظ إعدادات السياسة التربوية لوجود قيم غير صالحة: ${validation.errors.join(' | ')}`
      );
    }
    const updated_at =
      typeof configRecord.updated_at === 'string' &&
      configRecord.updated_at.trim().length > 0
        ? configRecord.updated_at
        : new Date().toISOString();
    const policy_version = computePolicyVersion({
      ...validation.sanitized,
      updated_at,
    });
    const fullConfig: AdaptivePolicyConfig = {
      policy_version,
      updated_at,
      ...validation.sanitized,
    };
    this.storage.setItem(STORAGE_KEYS.policy_config, JSON.stringify(fullConfig));
    return fullConfig;
  }

  // ==================== CHILDREN ====================
  public async getChildren(): Promise<ChildProfile[]> {
    const localData = this.readLocal<ChildProfile>(
      STORAGE_KEYS.children,
      INITIAL_CHILDREN
    );

    try {
      const { data, error } = await this.client
        .from('children')
        .select('*')
        .order('created_at', { ascending: true });

      if (!error && Array.isArray(data) && data.length > 0) {
        this.setOnlineStatus(true);
        const mergedMap = new Map<string, ChildProfile>();
        for (const c of localData) mergedMap.set(c.child_id, c);
        for (const r of data as ChildProfile[]) {
          mergedMap.set(r.child_id, {
            ...r,
            preferences:
              typeof r.preferences === 'object' && r.preferences
                ? r.preferences
                : {
                    sensory_notes: '',
                    calm_reinforcer: '',
                    avoid_triggers: '',
                  },
          });
        }
        const merged = Array.from(mergedMap.values());
        this.writeLocal(STORAGE_KEYS.children, merged);
        return merged;
      }
    } catch {
      this.setOnlineStatus(false);
    }

    return localData;
  }

  public async upsertChild(child: ChildProfile): Promise<ChildProfile[]> {
    const list = this.readLocal<ChildProfile>(
      STORAGE_KEYS.children,
      INITIAL_CHILDREN
    );
    const idx = list.findIndex((c) => c.child_id === child.child_id);
    if (idx >= 0) {
      list[idx] = child;
    } else {
      list.push(child);
    }
    this.writeLocal(STORAGE_KEYS.children, list);

    try {
      const { error } = await this.client.from('children').upsert(child);
      if (error) {
        const classified = classifySupabaseError(error);
        if (classified.category === 'network_offline') this.setOnlineStatus(false);
        this.enqueueSync(
          {
            table: 'children',
            action: 'upsert',
            primaryKey: 'child_id',
            payload: child as unknown as Record<string, unknown>,
          },
          classified
        );
      } else {
        this.setOnlineStatus(true);
      }
    } catch (err) {
      const classified = classifySupabaseError(err);
      this.setOnlineStatus(false);
      this.enqueueSync(
        {
          table: 'children',
          action: 'upsert',
          primaryKey: 'child_id',
          payload: child as unknown as Record<string, unknown>,
        },
        classified
      );
    }

    return list;
  }

  public async deleteChild(child_id: string): Promise<ChildProfile[]> {
    const list = this.readLocal<ChildProfile>(
      STORAGE_KEYS.children,
      INITIAL_CHILDREN
    ).filter((c) => c.child_id !== child_id);
    this.writeLocal(STORAGE_KEYS.children, list);

    try {
      const { error } = await this.client
        .from('children')
        .delete()
        .eq('child_id', child_id);
      if (error) {
        const classified = classifySupabaseError(error);
        if (classified.category === 'network_offline') this.setOnlineStatus(false);
        this.enqueueSync(
          {
            table: 'children',
            action: 'delete',
            primaryKey: 'child_id',
            payload: { child_id },
          },
          classified
        );
      }
    } catch (err) {
      const classified = classifySupabaseError(err);
      this.setOnlineStatus(false);
      this.enqueueSync(
        {
          table: 'children',
          action: 'delete',
          primaryKey: 'child_id',
          payload: { child_id },
        },
        classified
      );
    }

    return list;
  }

  // ==================== SESSIONS ====================
  public async saveSession(session: SessionRecord): Promise<void> {
    const currentPolicy = this.getPolicyConfig();
    const enrichedSession: SessionRecord = {
      ...session,
      policy_version: session.policy_version || currentPolicy.policy_version,
      policy_snapshot: session.policy_snapshot || currentPolicy,
    };

    const list = this.readLocal<SessionRecord>(STORAGE_KEYS.sessions, []);
    const idx = list.findIndex((s) => s.session_id === enrichedSession.session_id);
    if (idx >= 0) {
      list[idx] = enrichedSession;
    } else {
      list.unshift(enrichedSession);
    }
    this.writeLocal(STORAGE_KEYS.sessions, list);

    try {
      const { error } = await this.client
        .from('sessions')
        .upsert(enrichedSession);
      if (error) {
        const classified = classifySupabaseError(error);
        if (classified.category === 'network_offline') this.setOnlineStatus(false);

        // If `policy_version` or `policy_snapshot` columns are not yet migrated on `sessions`,
        // still sync the base session columns so the session row is present in the cloud,
        // AND keep the full payload queued under `blocked_missing_column` until migration runs.
        if (classified.category === 'missing_column') {
          const baseSessionPayload = {
            session_id: enrichedSession.session_id,
            activity_id: enrichedSession.activity_id,
            variation: enrichedSession.variation,
            participating_children: enrichedSession.participating_children,
            status: enrichedSession.status,
            started_at: enrichedSession.started_at,
            ended_at: enrichedSession.ended_at ?? null,
          };
          await this.client.from('sessions').upsert(baseSessionPayload);
        }

        this.enqueueSync(
          {
            table: 'sessions',
            action: 'upsert',
            primaryKey: 'session_id',
            payload: enrichedSession as unknown as Record<string, unknown>,
          },
          classified
        );
      } else {
        this.setOnlineStatus(true);
      }
    } catch (err) {
      const classified = classifySupabaseError(err);
      this.setOnlineStatus(false);
      this.enqueueSync(
        {
          table: 'sessions',
          action: 'upsert',
          primaryKey: 'session_id',
          payload: enrichedSession as unknown as Record<string, unknown>,
        },
        classified
      );
    }
  }

  // ==================== TURNS ====================
  /**
   * Retrieves `TurnRecord`s from both `localStorage` and Supabase cloud,
   * merging them by `turn_id` without duplication and preserving richer local fields.
   */
  public async getTurns(): Promise<TurnRecord[]> {
    const localData = this.readLocal<TurnRecord>(STORAGE_KEYS.turns, []);
    try {
      const { data, error } = await this.client
        .from('turns')
        .select('*')
        .order('created_at', { ascending: false });

      if (!error && Array.isArray(data) && data.length > 0) {
        this.setOnlineStatus(true);
        const map = new Map<string, TurnRecord>();
        for (const localTurn of localData) {
          map.set(localTurn.turn_id, localTurn);
        }
        for (const remoteTurn of data as TurnRecord[]) {
          const existingLocal = map.get(remoteTurn.turn_id);
          if (existingLocal) {
            // Merge without losing local extended adaptive fields
            map.set(remoteTurn.turn_id, {
              ...remoteTurn,
              ...existingLocal,
            });
          } else {
            map.set(remoteTurn.turn_id, remoteTurn);
          }
        }
        const merged = Array.from(map.values()).sort(
          (a, b) =>
            new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
        );
        this.writeLocal(STORAGE_KEYS.turns, merged);
        return merged;
      }
    } catch {
      this.setOnlineStatus(false);
    }
    return localData;
  }

  public async insertTurn(turn: TurnRecord): Promise<void> {
    const list = this.readLocal<TurnRecord>(STORAGE_KEYS.turns, []);
    const existingIdx = list.findIndex((t) => t.turn_id === turn.turn_id);
    if (existingIdx >= 0) {
      list[existingIdx] = turn;
    } else {
      list.unshift(turn);
    }
    this.writeLocal(STORAGE_KEYS.turns, list);

    const cloudPayload = toBaseCloudTurnPayload(turn);
    try {
      const { error } = await this.client.from('turns').insert(cloudPayload);
      if (error) {
        const classified = classifySupabaseError(error);
        if (classified.category === 'network_offline') this.setOnlineStatus(false);
        this.enqueueSync(
          {
            table: 'turns',
            action: 'upsert',
            primaryKey: 'turn_id',
            payload: cloudPayload,
          },
          classified
        );
      } else {
        this.setOnlineStatus(true);
      }
    } catch (err) {
      const classified = classifySupabaseError(err);
      this.setOnlineStatus(false);
      this.enqueueSync(
        {
          table: 'turns',
          action: 'upsert',
          primaryKey: 'turn_id',
          payload: cloudPayload,
        },
        classified
      );
    }
  }

  // ==================== OBSERVATIONS (Teacher Logs) ====================
  public async getObservations(): Promise<ObservationRecord[]> {
    const localData = this.readLocal<ObservationRecord>(
      STORAGE_KEYS.observations,
      INITIAL_OBSERVATIONS
    );
    try {
      const { data, error } = await this.client
        .from('observations')
        .select('*')
        .order('created_at', { ascending: false });

      if (!error && Array.isArray(data) && data.length > 0) {
        this.setOnlineStatus(true);
        const map = new Map<string, ObservationRecord>();
        for (const item of localData) map.set(item.observation_id, item);
        for (const r of data as ObservationRecord[]) {
          const existingLocal = map.get(r.observation_id);
          map.set(r.observation_id, {
            ...existingLocal,
            ...r,
            edit_history: Array.isArray(r.edit_history)
              ? r.edit_history
              : existingLocal?.edit_history ?? [],
          });
        }
        const merged = Array.from(map.values()).sort(
          (a, b) =>
            new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
        );
        this.writeLocal(STORAGE_KEYS.observations, merged);
        return merged;
      }
    } catch {
      this.setOnlineStatus(false);
    }
    return localData;
  }

  public async insertObservation(
    obs: ObservationRecord
  ): Promise<ObservationRecord[]> {
    const list = this.readLocal<ObservationRecord>(
      STORAGE_KEYS.observations,
      INITIAL_OBSERVATIONS
    );
    const existingIdx = list.findIndex(
      (o) => o.observation_id === obs.observation_id
    );
    if (existingIdx >= 0) {
      list[existingIdx] = obs;
    } else {
      list.unshift(obs);
    }
    this.writeLocal(STORAGE_KEYS.observations, list);

    const cloudPayload = toBaseCloudObservationPayload(obs);
    try {
      const { error } = await this.client
        .from('observations')
        .insert(cloudPayload);
      if (error) {
        const classified = classifySupabaseError(error);
        if (classified.category === 'network_offline') this.setOnlineStatus(false);
        this.enqueueSync(
          {
            table: 'observations',
            action: 'upsert',
            primaryKey: 'observation_id',
            payload: cloudPayload,
          },
          classified
        );
      } else {
        this.setOnlineStatus(true);
      }
    } catch (err) {
      const classified = classifySupabaseError(err);
      this.setOnlineStatus(false);
      this.enqueueSync(
        {
          table: 'observations',
          action: 'upsert',
          primaryKey: 'observation_id',
          payload: cloudPayload,
        },
        classified
      );
    }

    return list;
  }

  public async updateObservation(
    observation_id: string,
    updates: {
      note_text: string;
      response_type: ObservationRecord['response_type'];
      support_level: ObservationRecord['support_level'];
      initiation_type: ObservationRecord['initiation_type'];
      interaction_partner: ObservationRecord['interaction_partner'];
    }
  ): Promise<ObservationRecord[]> {
    const list = this.readLocal<ObservationRecord>(
      STORAGE_KEYS.observations,
      INITIAL_OBSERVATIONS
    );
    const idx = list.findIndex((o) => o.observation_id === observation_id);
    if (idx === -1) return list;

    const existing = list[idx];
    const historyEntry = {
      previous_text: existing.note_text,
      previous_response_type: existing.response_type,
      previous_support_level: existing.support_level,
      edited_at: new Date().toISOString(),
    };

    const updatedRecord: ObservationRecord = {
      ...existing,
      ...updates,
      edit_history: [...(existing.edit_history || []), historyEntry],
      updated_at: new Date().toISOString(),
    };

    list[idx] = updatedRecord;
    this.writeLocal(STORAGE_KEYS.observations, list);

    const cloudPayload = toBaseCloudObservationPayload(updatedRecord);
    try {
      const { error } = await this.client
        .from('observations')
        .update({
          note_text: updatedRecord.note_text,
          response_type: updatedRecord.response_type,
          support_level: updatedRecord.support_level,
          initiation_type: updatedRecord.initiation_type,
          interaction_partner: updatedRecord.interaction_partner,
          edit_history: updatedRecord.edit_history,
          updated_at: updatedRecord.updated_at,
        })
        .eq('observation_id', observation_id);

      if (error) {
        const classified = classifySupabaseError(error);
        if (classified.category === 'network_offline') this.setOnlineStatus(false);
        this.enqueueSync(
          {
            table: 'observations',
            action: 'upsert',
            primaryKey: 'observation_id',
            payload: cloudPayload,
          },
          classified
        );
      } else {
        this.setOnlineStatus(true);
      }
    } catch (err) {
      const classified = classifySupabaseError(err);
      this.setOnlineStatus(false);
      this.enqueueSync(
        {
          table: 'observations',
          action: 'upsert',
          primaryKey: 'observation_id',
          payload: cloudPayload,
        },
        classified
      );
    }

    return list;
  }

  public async deleteObservation(
    observation_id: string
  ): Promise<ObservationRecord[]> {
    const list = this.readLocal<ObservationRecord>(
      STORAGE_KEYS.observations,
      INITIAL_OBSERVATIONS
    ).filter((o) => o.observation_id !== observation_id);
    this.writeLocal(STORAGE_KEYS.observations, list);

    try {
      const { error } = await this.client
        .from('observations')
        .delete()
        .eq('observation_id', observation_id);
      if (error) {
        const classified = classifySupabaseError(error);
        if (classified.category === 'network_offline') this.setOnlineStatus(false);
        this.enqueueSync(
          {
            table: 'observations',
            action: 'delete',
            primaryKey: 'observation_id',
            payload: { observation_id },
          },
          classified
        );
      }
    } catch (err) {
      const classified = classifySupabaseError(err);
      this.setOnlineStatus(false);
      this.enqueueSync(
        {
          table: 'observations',
          action: 'delete',
          primaryKey: 'observation_id',
          payload: { observation_id },
        },
        classified
      );
    }

    return list;
  }

  // ==================== ADAPTIVE TRACES (Phase 2-A Dedicated Persistence) ====================

  private normalizeAdaptiveTrace(trace: AdaptiveTraceRecord): AdaptiveTraceRecord {
    const activePolicy = this.getPolicyConfig();
    const policySnapshot =
      trace.policy_snapshot && typeof trace.policy_snapshot === 'object'
        ? {
            ...activePolicy,
            ...trace.policy_snapshot,
          }
        : activePolicy;
    const policyVersion =
      trace.policy_version || computePolicyVersion(policySnapshot);
    policySnapshot.policy_version = policyVersion;

    const compositeKey =
      trace.composite_key ||
      buildCompositeObjectiveKey({
        child_id: trace.child_id,
        activity_id: trace.activity_id,
        variation: trace.variation,
        step_id: trace.step_id,
        objective_id: trace.objective_id,
      });

    return {
      ...trace,
      composite_key: compositeKey,
      policy_version: policyVersion,
      policy_snapshot: policySnapshot,
      secondary_rule_ids: Array.isArray(trace.secondary_rule_ids)
        ? trace.secondary_rule_ids
        : [],
      communication_channels: Array.isArray(trace.communication_channels)
        ? trace.communication_channels
        : [],
      support_types: Array.isArray(trace.support_types)
        ? trace.support_types
        : ['بدون دعم إضافي'],
      child_requests: Array.isArray(trace.child_requests)
        ? trace.child_requests
        : [],
      sensory_context: Array.isArray(trace.sensory_context)
        ? trace.sensory_context
        : [],
      recommended_ui_supports: Array.isArray(trace.recommended_ui_supports)
        ? trace.recommended_ui_supports
        : [],
      applied_ui_supports: Array.isArray(trace.applied_ui_supports)
        ? trace.applied_ui_supports
        : [],
      created_at: trace.created_at || new Date().toISOString(),
      updated_at: trace.updated_at || new Date().toISOString(),
    };
  }

  private applyTraceFilter(
    traces: AdaptiveTraceRecord[],
    filter?: AdaptiveTraceFilter
  ): AdaptiveTraceRecord[] {
    if (!filter) return traces;
    return traces.filter((t) => {
      if (filter.trace_id && t.trace_id !== filter.trace_id) return false;
      if (filter.child_id && t.child_id !== filter.child_id) return false;
      if (filter.activity_id && t.activity_id !== filter.activity_id) return false;
      if (filter.variation && t.variation !== filter.variation) return false;
      if (typeof filter.step_id === 'number' && t.step_id !== filter.step_id)
        return false;
      if (filter.objective_id && t.objective_id !== filter.objective_id)
        return false;
      if (filter.composite_key && t.composite_key !== filter.composite_key)
        return false;
      if (filter.session_id && t.session_id !== filter.session_id) return false;
      if (filter.turn_id && t.turn_id !== filter.turn_id) return false;
      if (
        filter.parent_turn_id !== undefined &&
        t.parent_turn_id !== filter.parent_turn_id
      )
        return false;
      return true;
    });
  }

  /**
   * Inserts or upserts an `AdaptiveTraceRecord` into `localStorage` and the dedicated
   * Supabase `adaptive_traces` table (or `sync_queue` on error/offline).
   * Automatically updates the parent trace's `next_turn_outcome` if `trace.parent_turn_id` is set.
   */
  public async insertAdaptiveTrace(
    trace: AdaptiveTraceRecord,
    options?: { autoUpdateParentOutcome?: boolean }
  ): Promise<AdaptiveTraceRecord[]> {
    const normalized = this.normalizeAdaptiveTrace(trace);
    const list = this.readLocal<AdaptiveTraceRecord>(
      STORAGE_KEYS.adaptive_traces,
      []
    );

    const existingIdx = list.findIndex((t) => t.trace_id === normalized.trace_id);
    if (existingIdx >= 0) {
      list[existingIdx] = normalized;
    } else {
      list.unshift(normalized);
    }
    this.writeLocal(STORAGE_KEYS.adaptive_traces, list);

    // Sync new trace to Supabase `adaptive_traces`
    try {
      const { error } = await this.client
        .from('adaptive_traces')
        .upsert(normalized);
      if (error) {
        const classified = classifySupabaseError(error);
        if (classified.category === 'network_offline') this.setOnlineStatus(false);
        this.enqueueSync(
          {
            table: 'adaptive_traces',
            action: 'upsert',
            primaryKey: 'trace_id',
            payload: normalized as unknown as Record<string, unknown>,
          },
          classified
        );
      } else {
        this.setOnlineStatus(true);
      }
    } catch (err) {
      const classified = classifySupabaseError(err);
      this.setOnlineStatus(false);
      this.enqueueSync(
        {
          table: 'adaptive_traces',
          action: 'upsert',
          primaryKey: 'trace_id',
          payload: normalized as unknown as Record<string, unknown>,
        },
        classified
      );
    }

    // If linked to a previous turn via `parent_turn_id`, update the previous trace's `next_turn_outcome`
    if (
      normalized.parent_turn_id &&
      options?.autoUpdateParentOutcome !== false
    ) {
      const outcome = deriveOutcomeFromChildTrace(normalized);
      await this.updateParentTraceOutcome(normalized.parent_turn_id, outcome);
    }

    return this.readLocal<AdaptiveTraceRecord>(STORAGE_KEYS.adaptive_traces, []);
  }

  /**
   * Updates an existing `AdaptiveTraceRecord` by `trace_id` locally and in Supabase / `sync_queue`,
   * strictly preserving `policy_version` and `policy_snapshot`.
   */
  public async updateAdaptiveTrace(
    trace_id: string,
    updates: Partial<AdaptiveTraceRecord>
  ): Promise<AdaptiveTraceRecord | null> {
    const list = this.readLocal<AdaptiveTraceRecord>(
      STORAGE_KEYS.adaptive_traces,
      []
    );
    const idx = list.findIndex((t) => t.trace_id === trace_id);
    if (idx === -1) return null;

    const existing = list[idx];
    const updated: AdaptiveTraceRecord = this.normalizeAdaptiveTrace({
      ...existing,
      ...updates,
      trace_id: existing.trace_id,
      policy_version: updates.policy_version || existing.policy_version,
      policy_snapshot: updates.policy_snapshot || existing.policy_snapshot,
      updated_at: new Date().toISOString(),
    });

    list[idx] = updated;
    this.writeLocal(STORAGE_KEYS.adaptive_traces, list);

    try {
      const { error } = await this.client
        .from('adaptive_traces')
        .upsert(updated);
      if (error) {
        const classified = classifySupabaseError(error);
        if (classified.category === 'network_offline') this.setOnlineStatus(false);
        this.enqueueSync(
          {
            table: 'adaptive_traces',
            action: 'upsert',
            primaryKey: 'trace_id',
            payload: updated as unknown as Record<string, unknown>,
          },
          classified
        );
      } else {
        this.setOnlineStatus(true);
      }
    } catch (err) {
      const classified = classifySupabaseError(err);
      this.setOnlineStatus(false);
      this.enqueueSync(
        {
          table: 'adaptive_traces',
          action: 'upsert',
          primaryKey: 'trace_id',
          payload: updated as unknown as Record<string, unknown>,
        },
        classified
      );
    }

    return updated;
  }

  /**
   * Updates `next_turn_outcome` on the parent trace identified by `parent_turn_id`.
   * Queries `getAdaptiveTraces({ turn_id: parent_turn_id })` so that parent traces
   * existing either locally or in Supabase cloud are retrieved, merged into localStorage,
   * and updated via `updateAdaptiveTrace()` without creating any dummy record if not found.
   */
  public async updateParentTraceOutcome(
    parent_turn_id: string,
    outcome: NextTurnOutcome
  ): Promise<AdaptiveTraceRecord | null> {
    const matches = await this.getAdaptiveTraces({ turn_id: parent_turn_id });
    const parentTrace = matches.find((t) => t.turn_id === parent_turn_id);
    if (!parentTrace) return null;
    return this.updateAdaptiveTrace(parentTrace.trace_id, {
      next_turn_outcome: outcome,
    });
  }

  /**
   * Retrieves `AdaptiveTraceRecord`s from `localStorage` and merges with Supabase `adaptive_traces`
   * without duplication (preferring the version with the newer `updated_at` timestamp).
   */
  public async getAdaptiveTraces(
    filter?: AdaptiveTraceFilter
  ): Promise<AdaptiveTraceRecord[]> {
    const localData = this.readLocal<AdaptiveTraceRecord>(
      STORAGE_KEYS.adaptive_traces,
      []
    );

    try {
      const { data, error } = await this.client
        .from('adaptive_traces')
        .select('*')
        .order('created_at', { ascending: false });

      if (!error && Array.isArray(data) && data.length > 0) {
        this.setOnlineStatus(true);
        const map = new Map<string, AdaptiveTraceRecord>();
        for (const localItem of localData) {
          map.set(
            localItem.trace_id,
            this.normalizeAdaptiveTrace(localItem)
          );
        }
        for (const remoteRaw of data as AdaptiveTraceRecord[]) {
          const remoteItem = this.normalizeAdaptiveTrace(remoteRaw);
          const existingLocal = map.get(remoteItem.trace_id);
          if (existingLocal) {
            const localTime = new Date(existingLocal.updated_at || existingLocal.created_at).getTime();
            const remoteTime = new Date(remoteItem.updated_at || remoteItem.created_at).getTime();
            map.set(
              remoteItem.trace_id,
              localTime >= remoteTime ? existingLocal : remoteItem
            );
          } else {
            map.set(remoteItem.trace_id, remoteItem);
          }
        }
        const merged = Array.from(map.values()).sort(
          (a, b) =>
            new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
        );
        this.writeLocal(STORAGE_KEYS.adaptive_traces, merged);
        return this.applyTraceFilter(merged, filter);
      }
    } catch {
      this.setOnlineStatus(false);
    }

    const sortedLocal = [...localData]
      .map((t) => this.normalizeAdaptiveTrace(t))
      .sort(
        (a, b) =>
          new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
      );
    return this.applyTraceFilter(sortedLocal, filter);
  }

  public async getAdaptiveTracesByChild(
    child_id: string
  ): Promise<AdaptiveTraceRecord[]> {
    return this.getAdaptiveTraces({ child_id });
  }

  public async getAdaptiveTracesBySession(
    session_id: string
  ): Promise<AdaptiveTraceRecord[]> {
    return this.getAdaptiveTraces({ session_id });
  }

  public async getAdaptiveTracesByObjective(
    query: {
      child_id: string;
      activity_id: ActivityId;
      variation: string;
      step_id: number;
      objective_id: string;
      exclude_turn_id?: string;
    },
    limit = 5
  ): Promise<AdaptiveTraceRecord[]> {
    const allForChild = await this.getAdaptiveTraces({
      child_id: query.child_id,
    });
    return getObjectiveHistory(allForChild, query, limit);
  }

  // ==================== SYSTEM EVENTS ====================
  public async getSystemEvents(): Promise<SystemEventRecord[]> {
    const localData = this.readLocal<SystemEventRecord>(
      STORAGE_KEYS.system_events,
      INITIAL_SYSTEM_EVENTS
    );
    try {
      const { data, error } = await this.client
        .from('system_events')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(100);

      if (!error && Array.isArray(data) && data.length > 0) {
        this.setOnlineStatus(true);
        const map = new Map<string, SystemEventRecord>();
        for (const item of localData) map.set(item.event_id, item);
        for (const r of data as SystemEventRecord[]) map.set(r.event_id, r);
        const merged = Array.from(map.values()).sort(
          (a, b) =>
            new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
        );
        this.writeLocal(STORAGE_KEYS.system_events, merged);
        return merged;
      }
    } catch {
      this.setOnlineStatus(false);
    }
    return localData;
  }

  public async logSystemEvent(
    event: Omit<SystemEventRecord, 'event_id' | 'source' | 'created_at'>
  ): Promise<SystemEventRecord[]> {
    const newEvent: SystemEventRecord = {
      ...event,
      event_id: `EVT-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      source: 'system',
      created_at: new Date().toISOString(),
    };

    const list = this.readLocal<SystemEventRecord>(
      STORAGE_KEYS.system_events,
      INITIAL_SYSTEM_EVENTS
    );
    list.unshift(newEvent);
    this.writeLocal(STORAGE_KEYS.system_events, list);

    try {
      const { error } = await this.client
        .from('system_events')
        .insert(newEvent);
      if (error) {
        const classified = classifySupabaseError(error);
        if (classified.category === 'network_offline') this.setOnlineStatus(false);
        this.enqueueSync(
          {
            table: 'system_events',
            action: 'upsert',
            primaryKey: 'event_id',
            payload: newEvent as unknown as Record<string, unknown>,
          },
          classified
        );
      } else {
        this.setOnlineStatus(true);
      }
    } catch (err) {
      const classified = classifySupabaseError(err);
      this.setOnlineStatus(false);
      this.enqueueSync(
        {
          table: 'system_events',
          action: 'upsert',
          primaryKey: 'event_id',
          payload: newEvent as unknown as Record<string, unknown>,
        },
        classified
      );
    }

    return list;
  }

  public async deleteSystemEvent(
    event_id: string
  ): Promise<SystemEventRecord[]> {
    const list = this.readLocal<SystemEventRecord>(
      STORAGE_KEYS.system_events,
      INITIAL_SYSTEM_EVENTS
    ).filter((e) => e.event_id !== event_id);
    this.writeLocal(STORAGE_KEYS.system_events, list);

    try {
      await this.client.from('system_events').delete().eq('event_id', event_id);
    } catch {
      // ignore offline delete error after local removal
    }

    return list;
  }

  // ==================== BACKUP & RESTORE ====================
  public exportFullBackupJSON(): string {
    const backup = {
      app: 'ASMAE EDU-INCLUSION | أسماء',
      exported_at: new Date().toISOString(),
      policy_config: this.getPolicyConfig(),
      children: this.readLocal(STORAGE_KEYS.children, INITIAL_CHILDREN),
      sessions: this.readLocal(STORAGE_KEYS.sessions, []),
      turns: this.readLocal(STORAGE_KEYS.turns, []),
      observations: this.readLocal(
        STORAGE_KEYS.observations,
        INITIAL_OBSERVATIONS
      ),
      adaptive_traces: this.readLocal(STORAGE_KEYS.adaptive_traces, []),
      system_events: this.readLocal(
        STORAGE_KEYS.system_events,
        INITIAL_SYSTEM_EVENTS
      ),
    };
    return JSON.stringify(backup, null, 2);
  }

  public importFullBackupJSON(jsonString: string): boolean {
    try {
      const parsed = JSON.parse(jsonString) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return false;
      }
      const backup = parsed as Record<string, unknown>;

      // Validate policy_config strictly BEFORE modifying any storage collection
      const hasPolicyConfig =
        Object.prototype.hasOwnProperty.call(backup, 'policy_config') &&
        backup.policy_config !== undefined;
      let validatedPolicyToSave:
        | (Omit<AdaptivePolicyConfig, 'policy_version'> & { updated_at: string })
        | null = null;

      if (hasPolicyConfig) {
        const rawPolicy = backup.policy_config;
        if (
          !rawPolicy ||
          typeof rawPolicy !== 'object' ||
          Array.isArray(rawPolicy)
        ) {
          return false;
        }
        const rawPolicyRecord = rawPolicy as Record<string, unknown>;
        const validation = validateAdaptivePolicyInput({
          ...DEFAULT_ADAPTIVE_POLICY,
          ...rawPolicyRecord,
        });
        if (!validation.valid || !validation.sanitized) {
          return false;
        }
        validatedPolicyToSave = {
          ...validation.sanitized,
          updated_at:
            typeof rawPolicyRecord.updated_at === 'string' &&
            rawPolicyRecord.updated_at.trim().length > 0
              ? rawPolicyRecord.updated_at
              : new Date().toISOString(),
        };
      }

      if (validatedPolicyToSave) {
        this.savePolicyConfig(validatedPolicyToSave);
      }
      if (Array.isArray(backup.children)) {
        this.writeLocal(STORAGE_KEYS.children, backup.children);
      }
      if (Array.isArray(backup.sessions)) {
        this.writeLocal(STORAGE_KEYS.sessions, backup.sessions);
      }
      if (Array.isArray(backup.turns)) {
        this.writeLocal(STORAGE_KEYS.turns, backup.turns);
      }
      if (Array.isArray(backup.observations)) {
        this.writeLocal(STORAGE_KEYS.observations, backup.observations);
      }
      if (Array.isArray(backup.adaptive_traces)) {
        this.writeLocal(STORAGE_KEYS.adaptive_traces, backup.adaptive_traces);
      }
      if (Array.isArray(backup.system_events)) {
        this.writeLocal(STORAGE_KEYS.system_events, backup.system_events);
      }
      return true;
    } catch {
      return false;
    }
  }
}

export const db = new DualSyncDatabase();

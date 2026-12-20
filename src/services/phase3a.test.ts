import { SupabaseClient } from '@supabase/supabase-js';
import { ACTIVITIES_CURRICULUM } from '../data/curriculum';
import {
  ChildProfile,
  ObservationRecord,
  TurnRecord,
} from '../types';
import { DualSyncDatabase, StorageLike } from './database';
import {
  MISSING_CHILD_ERROR_MESSAGE,
  mergeDeduplicatedObjectiveHistory,
  processTeacherAttemptSubmission,
  TeacherLogSubmissionPayload,
} from './adaptiveSessionController';
import { executeTeacherLogSubmission } from '../components/ResponseLogModal';

function assertCondition(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

class MockStorage implements StorageLike {
  private data = new Map<string, string>();
  public getItem(key: string): string | null {
    return this.data.has(key) ? this.data.get(key)! : null;
  }
  public setItem(key: string, value: string): void {
    this.data.set(key, value);
  }
  public removeItem(key: string): void {
    this.data.delete(key);
  }
}

function createOfflineMockSupabase(): SupabaseClient {
  const errResp = async () => ({
    data: null,
    error: { code: 'NETWORK_ERROR', message: 'Offline test mode' },
  });
  const selectChain = () => ({
    order: () => ({
      then: (resolve: (v: unknown) => unknown) => errResp().then(resolve),
      limit: errResp,
    }),
    limit: () => ({
      abortSignal: errResp,
      then: (resolve: (v: unknown) => unknown) => errResp().then(resolve),
    }),
    eq: () => ({
      order: () => ({
        then: (resolve: (v: unknown) => unknown) => errResp().then(resolve),
        limit: errResp,
      }),
      limit: errResp,
    }),
  });

  return {
    from: () => ({
      select: selectChain,
      upsert: errResp,
      insert: errResp,
      update: () => ({
        eq: errResp,
      }),
      delete: () => ({
        eq: errResp,
      }),
    }),
  } as unknown as SupabaseClient;
}

const SAMPLE_CHILD: ChildProfile = {
  child_id: 'CH-101',
  alias: 'سيف',
  avatar_symbol: '🦁',
  age_band: '6-8',
  communication_mode: 'إشارة + لفظي محدود',
  language_level: 1,
  wait_time: 10,
  preferences: {
    sensory_notes: 'يفضل الإضاءة الهادئة',
    calm_reinforcer: 'بطاقة نجمة هادئة',
    avoid_triggers: 'الأصوات المرتفعة المفاجئة',
  },
  created_at: '2026-12-01T08:00:00.000Z',
};

const GREETING_STEP = ACTIVITIES_CURRICULUM[0].variations[0].steps[0];
const TURNS_STEP_3 = ACTIVITIES_CURRICULUM[1].variations[0].steps[2];

function createDb(): DualSyncDatabase {
  return new DualSyncDatabase({
    client: createOfflineMockSupabase(),
    storage: new MockStorage(),
  });
}

async function runTests() {
  const results: Array<{ name: string; passed: boolean; error?: string }> = [];
  let fetchCallCount = 0;
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async () => {
    fetchCallCount += 1;
    throw new Error('Phase 3-A must NEVER invoke fetch / Gemini!');
  }) as unknown as typeof fetch;

  async function testCase(name: string, fn: () => Promise<void>) {
    try {
      await fn();
      results.push({ name, passed: true });
    } catch (err) {
      results.push({
        name,
        passed: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  let sampleGeneratedTraceJson = '';

  try {
    // 1. Valid attempt saves TurnRecord, ObservationRecord, AdaptiveTraceRecord with pending decision, no auto-apply, and accurate parent_turn_id
    await testCase(
      '1. Valid attempt persists linked TurnRecord, ObservationRecord & AdaptiveTraceRecord with accurate parent_turn_id and history deduplication',
      async () => {
        const db = createDb();

        // Seed one legacy turn (no trace) for this objective to verify parent_turn_id does NOT point to legacy-only turn
        const legacyTurn: TurnRecord = {
          turn_id: 'TRN-LEGACY-1',
          session_id: 'SES-001',
          child_id: SAMPLE_CHILD.child_id,
          child_alias: '🦁 سيف',
          activity_id: 'greeting',
          variation: 'تحية الصباح',
          step_id: GREETING_STEP.step_id,
          prompt_text: GREETING_STEP.defaultPrompt,
          prompt_source: 'static',
          response_type: 'صمت / انتظار هادئ',
          initiation_type: 'استجابة بعد التعليمة',
          support_level: 'مستقل',
          interaction_partner: 'أسماء',
          peer_cooperation: null,
          selected_card_label: null,
          wait_elapsed_sec: 10,
          recorded_by: 'teacher',
          created_at: '2026-12-10T09:00:00.000Z',
          objective_id: GREETING_STEP.objective.objective_id,
          observed_behavior: 'عدم ظهور استجابة',
        };
        await db.insertTurn(legacyTurn);

        const firstPayload: TeacherLogSubmissionPayload = {
          response_type: 'صمت / انتظار هادئ',
          initiation_type: 'استجابة بعد التعليمة',
          support_level: 'مستقل',
          interaction_partner: 'أسماء',
          peer_cooperation: null,
          note_text: 'لم يبدأ الاستجابة بعد التعليمة الأولى',
          attemptInput: {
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
            teacher_overrode_achievement: false,
            note_text: 'لم يبدأ الاستجابة بعد التعليمة الأولى',
            wait_elapsed_sec: 11,
          },
        };

        const res1 = await processTeacherAttemptSubmission(
          firstPayload,
          {
            sessionId: 'SES-100',
            turnId: 'TRN-A1',
            child: SAMPLE_CHILD,
            activityId: 'greeting',
            variation: 'تحية الصباح',
            step: GREETING_STEP,
            displayedPromptText: GREETING_STEP.defaultPrompt,
            promptSource: 'static',
            linguisticChangeNote: null,
            waitElapsedSec: 11,
            selectedCardLabel: null,
          },
          db
        );

        assertCondition(res1.saved === true, 'First valid submission should save');
        assertCondition(Boolean(res1.trace && res1.turn && res1.observation), 'All 3 linked records created');
        assertCondition(
          res1.trace!.parent_turn_id === null,
          'parent_turn_id must be null when only a legacy TurnRecord exists without an AdaptiveTraceRecord'
        );
        assertCondition(res1.trace!.teacher_decision === 'pending', 'teacher_decision must be pending');
        assertCondition(res1.trace!.applied_ui_supports.length === 0, 'applied_ui_supports must remain []');
        assertCondition(res1.trace!.applied_linguistic_strategy === null, 'applied_linguistic_strategy must remain null');
        assertCondition(res1.trace!.next_turn_outcome === 'pending', 'next_turn_outcome must be pending');
        assertCondition(res1.recommendation !== null, 'recommendation must be present for valid child');
        assertCondition(
          res1.recommendation!.consecutiveNoResponseCount === 2,
          `Expected consecutiveNoResponseCount=2 (1 legacy no-response + current), got ${res1.recommendation!.consecutiveNoResponseCount}`
        );

        // Now test second attempt on same objective -> parent_turn_id MUST point to TRN-A1 (the actual prior trace)
        const secondPayload: TeacherLogSubmissionPayload = {
          response_type: 'اختيار صورة',
          initiation_type: 'استجابة بعد تلميح',
          support_level: 'تلميح بصري',
          interaction_partner: 'أسماء',
          peer_cooperation: null,
          note_text: 'اختار بطاقة صباح الخير بعد تلميح بصري هادئ',
          attemptInput: {
            observed_behavior: 'تحقق الهدف',
            communication_channels: ['اختيار صورة'],
            primary_communication_channel: 'اختيار صورة',
            response_independence: 'بمساعدة',
            support_types: ['تلميح بصري'],
            primary_support_type: 'تلميح بصري',
            child_requests: [],
            sensory_context: ['بيئة هادئة ومناسبة'],
            evidence_record: {
              greeting_response_provided: true,
              appropriate_channel_used: true,
            },
            objective_achieved: true,
            teacher_overrode_achievement: false,
            note_text: 'اختار بطاقة صباح الخير بعد تلميح بصري هادئ',
            wait_elapsed_sec: 7,
          },
        };

        const res2 = await processTeacherAttemptSubmission(
          secondPayload,
          {
            sessionId: 'SES-100',
            turnId: 'TRN-A2',
            child: SAMPLE_CHILD,
            activityId: 'greeting',
            variation: 'تحية الصباح',
            step: GREETING_STEP,
            displayedPromptText: GREETING_STEP.defaultPrompt,
            promptSource: 'static',
            linguisticChangeNote: null,
            waitElapsedSec: 7,
            selectedCardLabel: 'صباح الخير',
          },
          db
        );

        assertCondition(res2.saved === true, 'Second valid submission should save');
        assertCondition(
          res2.trace!.parent_turn_id === 'TRN-A1',
          `parent_turn_id must link to prior AdaptiveTraceRecord turn_id (TRN-A1), got ${res2.trace!.parent_turn_id}`
        );

        // Check deduplication helper when TurnRecord + AdaptiveTraceRecord share turn_id
        const allTraces = await db.getAdaptiveTraces();
        const allTurns = await db.getTurns();
        const deduped = mergeDeduplicatedObjectiveHistory(allTraces, allTurns);
        const a1Count = deduped.filter((item) => item.turn_id === 'TRN-A1').length;
        assertCondition(a1Count === 1, 'mergeDeduplicatedObjectiveHistory must deduplicate overlapping turn_id');

        sampleGeneratedTraceJson = JSON.stringify(res2.trace, null, 2);
      }
    );

    // 2. Rejects V1 (مستقل + active support) and persists 0 records
    await testCase('2. Rejects V1 (مستقل + دعم فعلي) and persists 0 records', async () => {
      const db = createDb();
      const baseTurns = (await db.getTurns()).length;
      const baseObs = (await db.getObservations()).length;
      const baseTraces = (await db.getAdaptiveTraces()).length;

      const res = await processTeacherAttemptSubmission(
        {
          response_type: 'كلام',
          initiation_type: 'استجابة بعد التعليمة',
          support_level: 'مستقل',
          interaction_partner: 'أسماء',
          peer_cooperation: null,
          note_text: '',
          attemptInput: {
            observed_behavior: 'تحقق الهدف',
            communication_channels: ['كلام'],
            primary_communication_channel: 'كلام',
            response_independence: 'مستقل',
            support_types: ['تلميح بصري'],
            primary_support_type: 'تلميح بصري',
            child_requests: [],
            sensory_context: ['بيئة هادئة ومناسبة'],
            evidence_record: {
              greeting_response_provided: true,
              appropriate_channel_used: true,
            },
            objective_achieved: true,
            note_text: '',
          },
        },
        {
          sessionId: 'SES-V1',
          turnId: 'TRN-V1',
          child: SAMPLE_CHILD,
          activityId: 'greeting',
          variation: 'تحية الصباح',
          step: GREETING_STEP,
          displayedPromptText: GREETING_STEP.defaultPrompt,
          promptSource: 'static',
          linguisticChangeNote: null,
          waitElapsedSec: 4,
        },
        db
      );

      assertCondition(res.saved === false, 'V1 violation must not save');
      assertCondition(
        res.validation.blockingErrors.some((e) => e.ruleCode === 'V1'),
        'Expected V1 blocking error'
      );
      assertCondition((await db.getTurns()).length === baseTurns, '0 new turns persisted on V1 error');
      assertCondition((await db.getObservations()).length === baseObs, '0 new observations persisted on V1 error');
      assertCondition((await db.getAdaptiveTraces()).length === baseTraces, '0 new traces persisted on V1 error');
    });

    // 3. Rejects V2 (عدم ظهور استجابة + wrong independence / objective_achieved: true)
    await testCase('3. Rejects V2 (عدم ظهور استجابة مع استقلالية غير متوافقة أو تحقق الهدف) and persists 0 records', async () => {
      const db = createDb();
      const baseTurns = (await db.getTurns()).length;
      const baseObs = (await db.getObservations()).length;
      const baseTraces = (await db.getAdaptiveTraces()).length;

      const res = await processTeacherAttemptSubmission(
        {
          response_type: 'صمت / انتظار هادئ',
          initiation_type: 'استجابة بعد التعليمة',
          support_level: 'مستقل',
          interaction_partner: 'أسماء',
          peer_cooperation: null,
          note_text: '',
          attemptInput: {
            observed_behavior: 'عدم ظهور استجابة',
            communication_channels: [],
            primary_communication_channel: 'بدون قناة تواصل نشطة',
            response_independence: 'مستقل',
            support_types: ['بدون دعم إضافي'],
            primary_support_type: 'بدون دعم إضافي',
            child_requests: [],
            sensory_context: ['بيئة هادئة ومناسبة'],
            evidence_record: {
              greeting_response_provided: false,
              appropriate_channel_used: false,
            },
            objective_achieved: true,
            note_text: '',
          },
        },
        {
          sessionId: 'SES-V2',
          turnId: 'TRN-V2',
          child: SAMPLE_CHILD,
          activityId: 'greeting',
          variation: 'تحية الصباح',
          step: GREETING_STEP,
          displayedPromptText: GREETING_STEP.defaultPrompt,
          promptSource: 'static',
          linguisticChangeNote: null,
          waitElapsedSec: 10,
        },
        db
      );

      assertCondition(res.saved === false, 'V2 violation must not save');
      assertCondition(
        res.validation.blockingErrors.some((e) => e.ruleCode === 'V2'),
        'Expected V2 blocking error'
      );
      assertCondition((await db.getTurns()).length === baseTurns, '0 new turns persisted on V2 error');
      assertCondition((await db.getObservations()).length === baseObs, '0 new observations persisted on V2 error');
      assertCondition((await db.getAdaptiveTraces()).length === baseTraces, '0 new traces persisted on V2 error');
    });

    // 4. Rejects V3 (بدون دعم إضافي + active support)
    await testCase('4. Rejects V3 (الجمع بين بدون دعم إضافي ودعم فعلي) and persists 0 records', async () => {
      const db = createDb();
      const baseTurns = (await db.getTurns()).length;
      const baseObs = (await db.getObservations()).length;
      const baseTraces = (await db.getAdaptiveTraces()).length;

      const res = await processTeacherAttemptSubmission(
        {
          response_type: 'اختيار صورة',
          initiation_type: 'استجابة بعد تلميح',
          support_level: 'إعادة',
          interaction_partner: 'أسماء',
          peer_cooperation: null,
          note_text: '',
          attemptInput: {
            observed_behavior: 'محاولة جزئية',
            communication_channels: ['اختيار صورة'],
            primary_communication_channel: 'اختيار صورة',
            response_independence: 'بمساعدة',
            support_types: ['بدون دعم إضافي', 'إعادة التعليمات'],
            primary_support_type: 'إعادة التعليمات',
            child_requests: [],
            sensory_context: ['بيئة هادئة ومناسبة'],
            evidence_record: {
              greeting_response_provided: false,
              appropriate_channel_used: true,
            },
            objective_achieved: false,
            note_text: '',
          },
        },
        {
          sessionId: 'SES-V3',
          turnId: 'TRN-V3',
          child: SAMPLE_CHILD,
          activityId: 'greeting',
          variation: 'تحية الصباح',
          step: GREETING_STEP,
          displayedPromptText: GREETING_STEP.defaultPrompt,
          promptSource: 'static',
          linguisticChangeNote: null,
          waitElapsedSec: 6,
        },
        db
      );

      assertCondition(res.saved === false, 'V3 violation must not save');
      assertCondition(
        res.validation.blockingErrors.some((e) => e.ruleCode === 'V3'),
        'Expected V3 blocking error'
      );
      assertCondition((await db.getTurns()).length === baseTurns, '0 new turns persisted on V3 error');
      assertCondition((await db.getObservations()).length === baseObs, '0 new observations persisted on V3 error');
      assertCondition((await db.getAdaptiveTraces()).length === baseTraces, '0 new traces persisted on V3 error');
    });

    // 5. Rejects V4 (primary_communication_channel mismatch)
    await testCase('5. Rejects V4 (عدم تطابق القناة الأساسية مع قنوات التواصل النشطة) and persists 0 records', async () => {
      const db = createDb();
      const baseTurns = (await db.getTurns()).length;
      const baseObs = (await db.getObservations()).length;
      const baseTraces = (await db.getAdaptiveTraces()).length;

      const res = await processTeacherAttemptSubmission(
        {
          response_type: 'كلام',
          initiation_type: 'استجابة بعد التعليمة',
          support_level: 'مستقل',
          interaction_partner: 'أسماء',
          peer_cooperation: null,
          note_text: '',
          attemptInput: {
            observed_behavior: 'محاولة جزئية',
            communication_channels: ['اختيار صورة'],
            primary_communication_channel: 'كلام',
            response_independence: 'مستقل',
            support_types: ['بدون دعم إضافي'],
            primary_support_type: 'بدون دعم إضافي',
            child_requests: [],
            sensory_context: ['بيئة هادئة ومناسبة'],
            evidence_record: {
              greeting_response_provided: false,
              appropriate_channel_used: true,
            },
            objective_achieved: false,
            note_text: '',
          },
        },
        {
          sessionId: 'SES-V4',
          turnId: 'TRN-V4',
          child: SAMPLE_CHILD,
          activityId: 'greeting',
          variation: 'تحية الصباح',
          step: GREETING_STEP,
          displayedPromptText: GREETING_STEP.defaultPrompt,
          promptSource: 'static',
          linguisticChangeNote: null,
          waitElapsedSec: 5,
        },
        db
      );

      assertCondition(res.saved === false, 'V4 violation must not save');
      assertCondition(
        res.validation.blockingErrors.some((e) => e.ruleCode === 'V4'),
        'Expected V4 blocking error'
      );
      assertCondition((await db.getTurns()).length === baseTurns, '0 new turns persisted on V4 error');
      assertCondition((await db.getObservations()).length === baseObs, '0 new observations persisted on V4 error');
      assertCondition((await db.getAdaptiveTraces()).length === baseTraces, '0 new traces persisted on V4 error');
    });

    // 6. Rejects V5 (بيئة هادئة ومناسبة + sensory discomfort)
    await testCase('6. Rejects V5 (الجمع بين بيئة هادئة ومناسبة والانزعاج الحسي) and persists 0 records', async () => {
      const db = createDb();
      const baseTurns = (await db.getTurns()).length;
      const baseObs = (await db.getObservations()).length;
      const baseTraces = (await db.getAdaptiveTraces()).length;

      const res = await processTeacherAttemptSubmission(
        {
          response_type: 'إشارة',
          initiation_type: 'استجابة بعد التعليمة',
          support_level: 'مستقل',
          interaction_partner: 'أسماء',
          peer_cooperation: null,
          note_text: '',
          attemptInput: {
            observed_behavior: 'محاولة جزئية',
            communication_channels: ['إشارة'],
            primary_communication_channel: 'إشارة',
            response_independence: 'مستقل',
            support_types: ['بدون دعم إضافي'],
            primary_support_type: 'بدون دعم إضافي',
            child_requests: [],
            sensory_context: ['بيئة هادئة ومناسبة', 'انزعاج من الصوت'],
            evidence_record: {
              greeting_response_provided: false,
              appropriate_channel_used: true,
            },
            objective_achieved: false,
            note_text: '',
          },
        },
        {
          sessionId: 'SES-V5',
          turnId: 'TRN-V5',
          child: SAMPLE_CHILD,
          activityId: 'greeting',
          variation: 'تحية الصباح',
          step: GREETING_STEP,
          displayedPromptText: GREETING_STEP.defaultPrompt,
          promptSource: 'static',
          linguisticChangeNote: null,
          waitElapsedSec: 6,
        },
        db
      );

      assertCondition(res.saved === false, 'V5 violation must not save');
      assertCondition(
        res.validation.blockingErrors.some((e) => e.ruleCode === 'V5'),
        'Expected V5 blocking error'
      );
      assertCondition((await db.getTurns()).length === baseTurns, '0 new turns persisted on V5 error');
      assertCondition((await db.getObservations()).length === baseObs, '0 new observations persisted on V5 error');
      assertCondition((await db.getAdaptiveTraces()).length === baseTraces, '0 new traces persisted on V5 error');
    });

    // 7. Rejects V6 (تحقق الهدف + missing evidence without override note)
    await testCase('7. Rejects V6 (تحقق الهدف مع نقص الأدلة بدون تجاوز وملاحظة تفسيرية) and persists 0 records', async () => {
      const db = createDb();
      const baseTurns = (await db.getTurns()).length;
      const baseObs = (await db.getObservations()).length;
      const baseTraces = (await db.getAdaptiveTraces()).length;

      const res = await processTeacherAttemptSubmission(
        {
          response_type: 'اختيار صورة',
          initiation_type: 'استجابة بعد التعليمة',
          support_level: 'مستقل',
          interaction_partner: 'أسماء',
          peer_cooperation: null,
          note_text: 'قصير',
          attemptInput: {
            observed_behavior: 'تحقق الهدف',
            communication_channels: ['اختيار صورة'],
            primary_communication_channel: 'اختيار صورة',
            response_independence: 'مستقل',
            support_types: ['بدون دعم إضافي'],
            primary_support_type: 'بدون دعم إضافي',
            child_requests: [],
            sensory_context: ['بيئة هادئة ومناسبة'],
            evidence_record: {
              greeting_response_provided: false,
              appropriate_channel_used: true,
            },
            objective_achieved: true,
            teacher_overrode_achievement: false,
            note_text: 'قصير',
          },
        },
        {
          sessionId: 'SES-V6-FAIL',
          turnId: 'TRN-V6-FAIL',
          child: SAMPLE_CHILD,
          activityId: 'greeting',
          variation: 'تحية الصباح',
          step: GREETING_STEP,
          displayedPromptText: GREETING_STEP.defaultPrompt,
          promptSource: 'static',
          linguisticChangeNote: null,
          waitElapsedSec: 5,
        },
        db
      );

      assertCondition(res.saved === false, 'V6 without override + 5-char note must not save');
      assertCondition(
        res.validation.blockingErrors.some((e) => e.ruleCode === 'V6'),
        'Expected V6 blocking error'
      );
      assertCondition(
        res.validation.requiresTeacherOverrideNote === true,
        'Expected requiresTeacherOverrideNote=true'
      );
      assertCondition((await db.getTurns()).length === baseTurns, '0 new turns persisted on V6 error');
      assertCondition((await db.getObservations()).length === baseObs, '0 new observations persisted on V6 error');
      assertCondition((await db.getAdaptiveTraces()).length === baseTraces, '0 new traces persisted on V6 error');
    });

    // 8. Accepts V6 with teacher_overrode_achievement: true and >= 5 char explanatory note
    await testCase('8. Accepts V6 when teacher_overrode_achievement=true with >=5 char note, emits warning, and persists', async () => {
      const db = createDb();
      const note = 'الطفل ابتسم ولوّح بوضوح للتحية رغم عدم الضغط على البطاقة.';
      const res = await processTeacherAttemptSubmission(
        {
          response_type: 'إشارة',
          initiation_type: 'استجابة بعد التعليمة',
          support_level: 'مستقل',
          interaction_partner: 'أسماء',
          peer_cooperation: null,
          note_text: note,
          attemptInput: {
            observed_behavior: 'تحقق الهدف',
            communication_channels: ['إشارة'],
            primary_communication_channel: 'إشارة',
            response_independence: 'مستقل',
            support_types: ['بدون دعم إضافي'],
            primary_support_type: 'بدون دعم إضافي',
            child_requests: [],
            sensory_context: ['بيئة هادئة ومناسبة'],
            evidence_record: {
              greeting_response_provided: null,
              appropriate_channel_used: true,
            },
            objective_achieved: true,
            teacher_overrode_achievement: true,
            note_text: note,
          },
        },
        {
          sessionId: 'SES-V6-OK',
          turnId: 'TRN-V6-OK',
          child: SAMPLE_CHILD,
          activityId: 'greeting',
          variation: 'تحية الصباح',
          step: GREETING_STEP,
          displayedPromptText: GREETING_STEP.defaultPrompt,
          promptSource: 'static',
          linguisticChangeNote: null,
          waitElapsedSec: 6,
        },
        db
      );

      assertCondition(res.saved === true, 'V6 with teacher override and note should save');
      assertCondition(
        res.validation.warnings.some((w) => w.ruleCode === 'V6'),
        'Expected V6 warning when override applied'
      );
      assertCondition(res.trace!.teacher_overrode_achievement === true, 'Trace must record teacher_overrode_achievement=true');
      assertCondition(res.trace!.objective_achieved === true, 'Trace must record objective_achieved=true');
      assertCondition(res.observation!.teacher_overrode_achievement === true, 'Observation must record teacher_overrode_achievement=true');
    });

    // 9. Recommendation returned for review without applying UI supports or changing displayed prompt
    await testCase('9. Recommendation returned for review without auto-applying UI supports or changing displayed prompt', async () => {
      const db = createDb();
      const promptText = GREETING_STEP.defaultPrompt;
      const res = await processTeacherAttemptSubmission(
        {
          response_type: 'كلام',
          initiation_type: 'استجابة بعد التعليمة',
          support_level: 'مستقل',
          interaction_partner: 'أسماء',
          peer_cooperation: null,
          note_text: 'كرر كلمة الصباح فقط مع تشتت بصري',
          attemptInput: {
            observed_behavior: 'تكرار اللفظ (مصاداة)',
            communication_channels: ['كلام'],
            primary_communication_channel: 'كلام',
            response_independence: 'مستقل',
            support_types: ['بدون دعم إضافي'],
            primary_support_type: 'بدون دعم إضافي',
            child_requests: [],
            sensory_context: ['تشتت بصري من البطاقات'],
            evidence_record: {
              greeting_response_provided: false,
              appropriate_channel_used: true,
            },
            objective_achieved: false,
            note_text: 'كرر كلمة الصباح فقط مع تشتت بصري',
          },
        },
        {
          sessionId: 'SES-R6',
          turnId: 'TRN-R6',
          child: SAMPLE_CHILD,
          activityId: 'greeting',
          variation: 'تحية الصباح',
          step: GREETING_STEP,
          displayedPromptText: promptText,
          promptSource: 'static',
          linguisticChangeNote: null,
          waitElapsedSec: 8,
        },
        db
      );

      assertCondition(res.saved === true, 'R6 submission should save');
      assertCondition(res.recommendation !== null, 'recommendation must be present for R6');
      assertCondition(res.recommendation!.primaryRuleId === 'R6_REPEAT_SPEECH', 'Expected R6_REPEAT_SPEECH');
      assertCondition(res.recommendation!.recommendedUiSupports.length > 0, 'Recommended UI supports should be populated for review');
      assertCondition(res.recommendation!.recommendedLinguisticStrategy === 'linguistic_modeling', 'Recommended linguistic strategy should be linguistic_modeling');
      // Verify NOTHING was automatically applied in the persisted trace
      assertCondition(res.trace!.applied_ui_supports.length === 0, 'applied_ui_supports must stay empty in Phase 3-A');
      assertCondition(res.trace!.applied_linguistic_strategy === null, 'applied_linguistic_strategy must stay null in Phase 3-A');
      assertCondition(res.trace!.displayed_prompt_text === promptText, 'displayed_prompt_text must stay unchanged');
      assertCondition(res.trace!.teacher_decision === 'pending', 'teacher_decision must stay pending');
    });

    // 10. Break request / refusal / exhaustion triggers R1_BREAK_OR_REFUSAL with canInvokeGemini: false
    await testCase('10. Break request / refusal / exhaustion triggers R1_BREAK_OR_REFUSAL with canInvokeGemini=false', async () => {
      const db = createDb();
      const res = await processTeacherAttemptSubmission(
        {
          response_type: 'صمت / انتظار هادئ',
          initiation_type: 'استجابة بعد التعليمة',
          support_level: 'مستقل',
          interaction_partner: 'أسماء',
          peer_cooperation: null,
          note_text: 'أشار الطفل لطلب استراحة وبدا عليه الإجهاد',
          attemptInput: {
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
            note_text: 'أشار الطفل لطلب استراحة وبدا عليه الإجهاد',
          },
        },
        {
          sessionId: 'SES-R1',
          turnId: 'TRN-R1',
          child: SAMPLE_CHILD,
          activityId: 'greeting',
          variation: 'تحية الصباح',
          step: GREETING_STEP,
          displayedPromptText: GREETING_STEP.defaultPrompt,
          promptSource: 'static',
          linguisticChangeNote: null,
          waitElapsedSec: 4,
        },
        db
      );

      assertCondition(res.saved === true, 'Break/refusal submission should save');
      assertCondition(res.recommendation !== null, 'recommendation must be present for R1');
      assertCondition(res.recommendation!.primaryRuleId === 'R1_BREAK_OR_REFUSAL', 'Expected R1_BREAK_OR_REFUSAL');
      assertCondition(res.recommendation!.canInvokeGemini === false, 'canInvokeGemini must be false for R1');
      assertCondition(res.recommendation!.recommendedLinguisticStrategy === null, 'recommendedLinguisticStrategy must be null for R1');
      assertCondition(
        res.recommendation!.recommendedUiSupports.includes('calm_break_pause'),
        'Expected calm_break_pause in recommendedUiSupports'
      );
      assertCondition(res.trace!.triggered_rule_id === 'R1_BREAK_OR_REFUSAL', 'Trace must record R1_BREAK_OR_REFUSAL');
    });

    // 11. Legacy fields preserved intact in saved TurnRecord & ObservationRecord for reports
    await testCase('11. Legacy fields preserved intact in saved TurnRecord & ObservationRecord for reports/Excel', async () => {
      const db = createDb();
      const res = await processTeacherAttemptSubmission(
        {
          response_type: 'تفاعل مع زميل',
          initiation_type: 'مبادرة ذاتية',
          support_level: 'مستقل',
          interaction_partner: 'زميل فعلي',
          peer_cooperation: true,
          note_text: 'بادر بمصافحة زميله وتبادل الدور بنجاح',
          attemptInput: {
            observed_behavior: 'تحقق الهدف',
            communication_channels: ['تفاعل مع زميل'],
            primary_communication_channel: 'تفاعل مع زميل',
            response_independence: 'مستقل',
            support_types: ['بدون دعم إضافي'],
            primary_support_type: 'بدون دعم إضافي',
            child_requests: [],
            sensory_context: ['بيئة هادئة ومناسبة'],
            evidence_record: {
              closing_routine_acknowledged: true,
              appropriate_channel_used: true,
            },
            objective_achieved: true,
            note_text: 'بادر بمصافحة زميله وتبادل الدور بنجاح',
          },
        },
        {
          sessionId: 'SES-LEG',
          turnId: 'TRN-LEG',
          child: SAMPLE_CHILD,
          activityId: 'turn_taking',
          variation: ACTIVITIES_CURRICULUM[1].variations[0].variationId,
          step: TURNS_STEP_3,
          displayedPromptText: TURNS_STEP_3.defaultPrompt,
          promptSource: 'static',
          linguisticChangeNote: null,
          waitElapsedSec: 6,
          selectedCardLabel: 'دوري الآن',
        },
        db
      );

      assertCondition(res.saved === true, 'Legacy preservation test submission should save');
      const savedTurn = res.turn!;
      const savedObs = res.observation as ObservationRecord;

      assertCondition(savedTurn.response_type === 'تفاعل مع زميل', 'Turn response_type preserved');
      assertCondition(savedTurn.initiation_type === 'مبادرة ذاتية', 'Turn initiation_type preserved');
      assertCondition(savedTurn.support_level === 'مستقل', 'Turn support_level preserved');
      assertCondition(savedTurn.interaction_partner === 'زميل فعلي', 'Turn interaction_partner preserved');
      assertCondition(savedTurn.peer_cooperation === true, 'Turn peer_cooperation preserved');
      assertCondition(savedTurn.selected_card_label === 'دوري الآن', 'Turn selected_card_label preserved');

      assertCondition(savedObs.response_type === 'تفاعل مع زميل', 'Obs response_type preserved');
      assertCondition(savedObs.initiation_type === 'مبادرة ذاتية', 'Obs initiation_type preserved');
      assertCondition(savedObs.support_level === 'مستقل', 'Obs support_level preserved');
      assertCondition(savedObs.interaction_partner === 'زميل فعلي', 'Obs interaction_partner preserved');
      assertCondition(savedObs.peer_cooperation === true, 'Obs peer_cooperation preserved');
      assertCondition(
        savedObs.note_text === 'بادر بمصافحة زميله وتبادل الدور بنجاح',
        'Obs note_text preserved'
      );
    });

    // 13. Rejects processTeacherAttemptSubmission when child = null (or blank child_id)
    await testCase('13. Rejects processTeacherAttemptSubmission when child is null or has blank child_id', async () => {
      const db = createDb();
      const validPayload: TeacherLogSubmissionPayload = {
        response_type: 'كلام',
        initiation_type: 'استجابة بعد التعليمة',
        support_level: 'مستقل',
        interaction_partner: 'أسماء',
        peer_cooperation: null,
        note_text: 'محاولة بدون ملف طفل محدد',
        attemptInput: {
          observed_behavior: 'تحقق الهدف',
          communication_channels: ['كلام'],
          primary_communication_channel: 'كلام',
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
          note_text: 'محاولة بدون ملف طفل محدد',
          wait_elapsed_sec: 4,
        },
      };

      const resNull = await processTeacherAttemptSubmission(
        validPayload,
        {
          sessionId: 'SES-NULL',
          turnId: 'TRN-NULL-1',
          child: null,
          activityId: 'greeting',
          variation: 'تحية الصباح',
          step: GREETING_STEP,
          displayedPromptText: GREETING_STEP.defaultPrompt,
          promptSource: 'static',
          linguisticChangeNote: null,
          waitElapsedSec: 4,
        },
        db
      );

      assertCondition(resNull.saved === false, 'child=null must be rejected');
      assertCondition(resNull.validation.valid === false, 'validation.valid must be false for child=null');
      assertCondition(resNull.recommendation === null, 'recommendation must be null when child is missing');
      assertCondition(
        resNull.errorMessage === MISSING_CHILD_ERROR_MESSAGE,
        `Expected exact missing-child message, got: ${resNull.errorMessage}`
      );
      assertCondition(resNull.trace === undefined, 'trace must be undefined');
      assertCondition(resNull.turn === undefined, 'turn must be undefined');
      assertCondition(resNull.observation === undefined, 'observation must be undefined');

      // Also verify blank whitespace child_id is rejected
      const blankChild: ChildProfile = { ...SAMPLE_CHILD, child_id: '   ' };
      const resBlank = await processTeacherAttemptSubmission(
        validPayload,
        {
          sessionId: 'SES-BLANK',
          turnId: 'TRN-BLANK-1',
          child: blankChild,
          activityId: 'greeting',
          variation: 'تحية الصباح',
          step: GREETING_STEP,
          displayedPromptText: GREETING_STEP.defaultPrompt,
          promptSource: 'static',
          linguisticChangeNote: null,
          waitElapsedSec: 4,
        },
        db
      );
      assertCondition(resBlank.saved === false, 'blank child_id must be rejected');
      assertCondition(resBlank.errorMessage === MISSING_CHILD_ERROR_MESSAGE, 'blank child_id error message mismatch');
    });

    // 14. Ensures 0 TurnRecord, ObservationRecord, AdaptiveTraceRecord, or ADAPTIVE_RECOMMENDATION event saved when child = null
    await testCase('14. Persists 0 TurnRecord, ObservationRecord, AdaptiveTraceRecord, or ADAPTIVE_RECOMMENDATION events when child = null', async () => {
      const db = createDb();
      const baseTurns = (await db.getTurns()).length;
      const baseObs = (await db.getObservations()).length;
      const baseTraces = (await db.getAdaptiveTraces()).length;
      const baseEvents = (await db.getSystemEvents()).length;

      const res = await processTeacherAttemptSubmission(
        {
          response_type: 'اختيار صورة',
          initiation_type: 'استجابة بعد التعليمة',
          support_level: 'مستقل',
          interaction_partner: 'أسماء',
          peer_cooperation: null,
          note_text: 'اختبار عدم الحفظ بدون طفل',
          attemptInput: {
            observed_behavior: 'تحقق الهدف',
            communication_channels: ['اختيار صورة'],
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
            note_text: 'اختبار عدم الحفظ بدون طفل',
            wait_elapsed_sec: 5,
          },
        },
        {
          sessionId: 'SES-NO-SAVE',
          turnId: 'TRN-NO-SAVE',
          child: null,
          activityId: 'greeting',
          variation: 'تحية الصباح',
          step: GREETING_STEP,
          displayedPromptText: GREETING_STEP.defaultPrompt,
          promptSource: 'static',
          linguisticChangeNote: null,
          waitElapsedSec: 5,
        },
        db
      );

      assertCondition(res.saved === false, 'Attempt with null child must not save');
      assertCondition((await db.getTurns()).length === baseTurns, '0 new turns persisted');
      assertCondition((await db.getObservations()).length === baseObs, '0 new observations persisted');
      assertCondition((await db.getAdaptiveTraces()).length === baseTraces, '0 new traces persisted');
      assertCondition((await db.getSystemEvents()).length === baseEvents, '0 new system events persisted');
    });

    // 15. Ensures NO synthetic child_id = CH-101 or child_alias = طفل غير محدد is ever created when child = null
    await testCase('15. Never synthesizes child_id=CH-101 or default child_alias when child = null', async () => {
      const db = createDb();
      const beforeObsCh101 = (await db.getObservations()).filter((o) => o.child_id === 'CH-101').length;

      const res = await processTeacherAttemptSubmission(
        {
          response_type: 'إشارة',
          initiation_type: 'استجابة بعد التعليمة',
          support_level: 'مستقل',
          interaction_partner: 'أسماء',
          peer_cooperation: null,
          note_text: 'فحص عدم إنشاء معرف CH-101 اصطناعياً',
          attemptInput: {
            observed_behavior: 'محاولة جزئية',
            communication_channels: ['إشارة'],
            primary_communication_channel: 'إشارة',
            response_independence: 'مستقل',
            support_types: ['بدون دعم إضافي'],
            primary_support_type: 'بدون دعم إضافي',
            child_requests: [],
            sensory_context: ['بيئة هادئة ومناسبة'],
            evidence_record: {
              greeting_response_provided: false,
              appropriate_channel_used: true,
            },
            objective_achieved: false,
            note_text: 'فحص عدم إنشاء معرف CH-101 اصطناعياً',
            wait_elapsed_sec: 6,
          },
        },
        {
          sessionId: 'SES-NO-FAKE-ID',
          turnId: 'TRN-NO-FAKE-ID',
          child: null,
          activityId: 'greeting',
          variation: 'تحية الصباح',
          step: GREETING_STEP,
          displayedPromptText: GREETING_STEP.defaultPrompt,
          promptSource: 'static',
          linguisticChangeNote: null,
          waitElapsedSec: 6,
        },
        db
      );

      assertCondition(res.saved === false, 'Must reject null child');
      const serialized = JSON.stringify(res);
      assertCondition(!serialized.includes('CH-101'), 'Result must not reference synthetic CH-101');
      assertCondition(!serialized.includes('طفل غير محدد'), 'Result must not reference synthetic child_alias');

      const afterTurnsCh101 = (await db.getTurns()).filter((t) => t.child_id === 'CH-101').length;
      const afterObsCh101 = (await db.getObservations()).filter((o) => o.child_id === 'CH-101').length;
      const afterTracesCh101 = (await db.getAdaptiveTraces()).filter((t) => t.child_id === 'CH-101').length;

      assertCondition(afterTurnsCh101 === 0, 'No CH-101 turn created');
      assertCondition(afterObsCh101 === beforeObsCh101, 'No new CH-101 observation created');
      assertCondition(afterTracesCh101 === 0, 'No CH-101 adaptive trace created');
    });

    // 16. Ensures successful submission uses the real selected child_id (non-CH-101)
    await testCase('16. Successful submission stores the exact real child_id and alias across all 3 records', async () => {
      const db = createDb();
      const realChild: ChildProfile = {
        child_id: 'CH-REAL-909',
        alias: 'مريم',
        avatar_symbol: '🦋',
        age_band: '9-10',
        communication_mode: 'لفظي',
        language_level: 2,
        wait_time: 12,
        preferences: {
          sensory_notes: 'تفضل الهدوء التام',
          calm_reinforcer: 'ملصق فراشة',
          avoid_triggers: 'الأصوات المفاجئة',
        },
        created_at: '2026-12-15T10:00:00.000Z',
      };

      const res = await processTeacherAttemptSubmission(
        {
          response_type: 'كلام',
          initiation_type: 'استجابة بعد التعليمة',
          support_level: 'مستقل',
          interaction_partner: 'أسماء',
          peer_cooperation: null,
          note_text: 'نطقت التحية بوضوح تام',
          attemptInput: {
            observed_behavior: 'تحقق الهدف',
            communication_channels: ['كلام'],
            primary_communication_channel: 'كلام',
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
            note_text: 'نطقت التحية بوضوح تام',
            wait_elapsed_sec: 5,
          },
        },
        {
          sessionId: 'SES-REAL-909',
          turnId: 'TRN-REAL-909',
          child: realChild,
          activityId: 'greeting',
          variation: 'تحية الصباح',
          step: GREETING_STEP,
          displayedPromptText: GREETING_STEP.defaultPrompt,
          promptSource: 'static',
          linguisticChangeNote: null,
          waitElapsedSec: 5,
        },
        db
      );

      assertCondition(res.saved === true, 'Real child submission must save');
      assertCondition(res.turn!.child_id === 'CH-REAL-909', 'Turn child_id must match real child');
      assertCondition(res.observation!.child_id === 'CH-REAL-909', 'Observation child_id must match real child');
      assertCondition(res.trace!.child_id === 'CH-REAL-909', 'Trace child_id must match real child');
      assertCondition(res.trace!.child_alias === '🦋 مريم', 'Trace child_alias must match real child');
      assertCondition(
        res.trace!.composite_key.startsWith('CH-REAL-909__'),
        'Trace composite_key must be keyed by real child_id'
      );
      assertCondition(
        res.trace!.reference_wait_time_sec === 12,
        'Trace reference_wait_time_sec must match real child wait_time'
      );
    });

    // 17. Modal submission error handling: displays understandable error, keeps modal open, resets saving state
    await testCase('17. ResponseLogModal submission error handling shows clear message, keeps modal open, and resets saving state', async () => {
      const dummyPayload: TeacherLogSubmissionPayload = {
        response_type: 'كلام',
        initiation_type: 'استجابة بعد التعليمة',
        support_level: 'مستقل',
        interaction_partner: 'أسماء',
        peer_cooperation: null,
        note_text: 'اختبار فشل الإرسال',
        attemptInput: {
          observed_behavior: 'تحقق الهدف',
          communication_channels: ['كلام'],
          primary_communication_channel: 'كلام',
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
          note_text: 'اختبار فشل الإرسال',
          wait_elapsed_sec: 4,
        },
      };

      // Case A: onSaveLog throws an exception
      let closeCallsA = 0;
      const savingStatesA: boolean[] = [];
      const capturedA: { error: string | null } = { error: null };
      const outcomeA = await executeTeacherLogSubmission({
        payload: dummyPayload,
        onSaveLog: async () => {
          throw new Error('انقطع الاتصال بقاعدة البيانات');
        },
        onClose: () => {
          closeCallsA += 1;
        },
        setSaving: (s) => savingStatesA.push(s),
        setServerValidation: () => {},
        setSubmissionError: (msg) => {
          capturedA.error = msg;
        },
      });

      assertCondition(outcomeA.saved === false, 'Thrown error must yield saved=false');
      assertCondition(closeCallsA === 0, 'Modal must stay open when onSaveLog throws');
      assertCondition(
        savingStatesA[0] === true && savingStatesA[savingStatesA.length - 1] === false,
        'saving state must start true and reset to false on throw'
      );
      assertCondition(
        Boolean(
          capturedA.error &&
            capturedA.error.includes('تعذر حفظ المحاولة') &&
            capturedA.error.includes('انقطع الاتصال بقاعدة البيانات')
        ),
        `Expected understandable Arabic error message, got: ${capturedA.error}`
      );

      // Case B: onSaveLog returns { saved: false, errorMessage: MISSING_CHILD_ERROR_MESSAGE }
      let closeCallsB = 0;
      const savingStatesB: boolean[] = [];
      const capturedB: { error: string | null } = { error: null };
      const outcomeB = await executeTeacherLogSubmission({
        payload: dummyPayload,
        onSaveLog: async () => ({
          saved: false,
          errorMessage: MISSING_CHILD_ERROR_MESSAGE,
          validation: {
            valid: false,
            blockingErrors: [],
            warnings: [],
            requiresTeacherOverrideNote: false,
          },
          recommendation: null,
        }),
        onClose: () => {
          closeCallsB += 1;
        },
        setSaving: (s) => savingStatesB.push(s),
        setServerValidation: () => {},
        setSubmissionError: (msg) => {
          capturedB.error = msg;
        },
      });

      assertCondition(outcomeB.saved === false, 'Unsaved missing-child result must yield saved=false');
      assertCondition(closeCallsB === 0, 'Modal must stay open on unsaved missing-child result');
      assertCondition(
        savingStatesB[0] === true && savingStatesB[savingStatesB.length - 1] === false,
        'saving state must start true and reset to false on unsaved result'
      );
      assertCondition(
        capturedB.error === MISSING_CHILD_ERROR_MESSAGE,
        `Expected exact missing-child error message in modal, got: ${capturedB.error}`
      );
    });

    // 12. Confirm 0 Gemini / fetch calls across entire Phase 3-A flow
    await testCase('12. Zero Gemini / fetch API calls across entire Phase 3-A test suite', async () => {
      assertCondition(
        fetchCallCount === 0,
        `Expected 0 fetch calls in Phase 3-A, got ${fetchCallCount}`
      );
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  let passedCount = 0;
  for (const r of results) {
    if (r.passed) {
      passedCount += 1;
      console.log(`PASS: ${r.name}`);
    } else {
      console.error(`FAIL: ${r.name} -> ${r.error}`);
    }
  }

  console.log(`\nPhase 3-A Tests: ${passedCount}/${results.length} passed.`);
  if (sampleGeneratedTraceJson) {
    console.log('\n--- SAMPLE REAL AdaptiveTraceRecord GENERATED IN TEST 1 ---');
    console.log(sampleGeneratedTraceJson);
    console.log('--- END SAMPLE ---\n');
  }

  if (passedCount !== results.length) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});

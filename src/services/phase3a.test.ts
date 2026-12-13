import { SupabaseClient } from '@supabase/supabase-js';
import { ACTIVITIES_CURRICULUM } from '../data/curriculum';
import {
  ChildProfile,
  ObservationRecord,
  TurnRecord,
} from '../types';
import { DualSyncDatabase, StorageLike } from './database';
import {
  mergeDeduplicatedObjectiveHistory,
  processTeacherAttemptSubmission,
  TeacherLogSubmissionPayload,
} from './adaptiveSessionController';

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
        assertCondition(
          res1.recommendation.consecutiveNoResponseCount === 2,
          `Expected consecutiveNoResponseCount=2 (1 legacy no-response + current), got ${res1.recommendation.consecutiveNoResponseCount}`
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
      assertCondition(res.recommendation.primaryRuleId === 'R6_REPEAT_SPEECH', 'Expected R6_REPEAT_SPEECH');
      assertCondition(res.recommendation.recommendedUiSupports.length > 0, 'Recommended UI supports should be populated for review');
      assertCondition(res.recommendation.recommendedLinguisticStrategy === 'linguistic_modeling', 'Recommended linguistic strategy should be linguistic_modeling');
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
      assertCondition(res.recommendation.primaryRuleId === 'R1_BREAK_OR_REFUSAL', 'Expected R1_BREAK_OR_REFUSAL');
      assertCondition(res.recommendation.canInvokeGemini === false, 'canInvokeGemini must be false for R1');
      assertCondition(res.recommendation.recommendedLinguisticStrategy === null, 'recommendedLinguisticStrategy must be null for R1');
      assertCondition(
        res.recommendation.recommendedUiSupports.includes('calm_break_pause'),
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

import * as fs from 'node:fs';
import * as path from 'node:path';
import { ACTIVITIES_CURRICULUM } from '../data/curriculum';
import { ChildProfile, StepDefinition } from '../types';
import {
  AI_PROVIDER_STORAGE_KEYS,
  CLAUDE_KEY_MISSING_SELECTION_ALERT_AR,
  CLAUDE_MODEL_OPTIONS,
  DEFAULT_AI_PROVIDER,
  DEFAULT_CLAUDE_MODEL,
  DEFAULT_GEMINI_MODEL,
  INVALID_CHILD_FOR_SIMPLIFY_MESSAGE_AR,
  buildConstrainedSimplifyPayload,
  getAIModelShortLabel,
  getSavedAIProviderConfig,
  normalizeAIProviderConfig,
  resolveV2SimplifyResponse,
  saveAIProviderConfig,
  selectAIProviderConfigWithAvailability,
  selectDeterministicV2Strategy,
  validateChildLevelForSimplify,
} from './simplifyRequestService';

function assertCondition(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

const VISUAL_CHILD: ChildProfile = {
  child_id: 'CH-V2-01',
  alias: 'ريم',
  avatar_symbol: '🦋',
  age_band: '6-8',
  communication_mode: 'بصري / بطاقات',
  language_level: 2,
  wait_time: 10,
  preferences: {
    sensory_notes: 'هادئة',
    calm_reinforcer: 'بطاقة نجمة',
    avoid_triggers: 'الأصوات العالية',
  },
  created_at: '2026-12-23T09:00:00.000Z',
};

const VERBAL_CHILD: ChildProfile = {
  ...VISUAL_CHILD,
  child_id: 'CH-V2-02',
  alias: 'كريم',
  communication_mode: 'لفظي',
  language_level: 1,
};

const GREETING_VARIATION = ACTIVITIES_CURRICULUM[0].variations[0];
const GREETING_STEP_2 = GREETING_VARIATION.steps[1];

async function runTests() {
  const results: Array<{ name: string; passed: boolean; error?: string }> = [];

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

  // 1. Valid V2.2 payload includes all 12 exact required fields & real curriculum metadata
  await testCase(
    '1. buildConstrainedSimplifyPayload builds exact V2.2 contract payload with real activity, variation, step, objective, and policy fields',
    async () => {
      const built = buildConstrainedSimplifyPayload({
        activityId: 'greeting',
        variation: GREETING_VARIATION.variationId,
        step: GREETING_STEP_2,
        originalPrompt: GREETING_STEP_2.defaultPrompt,
        child: VERBAL_CHILD,
        attemptIndex: 0,
        previousPrompts: [GREETING_STEP_2.defaultPrompt],
        activeSessionPolicy: { allowRhythmicClozeForNonVerbal: false },
      });

      assertCondition(built.ready === true, 'Payload should be ready for valid child');
      if (!built.ready) return;

      const p = built.payload;
      assertCondition(p.activityId === 'greeting', 'activityId mismatch');
      assertCondition(p.variation === GREETING_VARIATION.variationId, 'variation mismatch');
      assertCondition(p.stepId === GREETING_STEP_2.step_id, 'stepId mismatch');
      assertCondition(
        p.objectiveId === GREETING_STEP_2.objective.objective_id,
        'objectiveId mismatch'
      );
      assertCondition(
        p.objectiveTitle === GREETING_STEP_2.objective.objective_title,
        'objectiveTitle mismatch'
      );
      assertCondition(
        p.originalPrompt === GREETING_STEP_2.defaultPrompt,
        'originalPrompt mismatch'
      );
      assertCondition(p.languageLevel === 1, 'languageLevel must come from child');
      assertCondition(p.communicationMode === 'لفظي', 'communicationMode must come from child');
      assertCondition(
        p.linguisticStrategy === 'core_reduction',
        `Expected attemptIndex=0 -> core_reduction, got ${p.linguisticStrategy}`
      );
      assertCondition(
        Array.isArray(p.approvedCardsList) &&
          p.approvedCardsList.length === GREETING_STEP_2.cards.length,
        'approvedCardsList must match official step cards'
      );
      assertCondition(
        p.policyConfig.allowRhythmicClozeForNonVerbal === false,
        'policyConfig.allowRhythmicClozeForNonVerbal must match activeSessionPolicy'
      );
      // Verify zero legacy snake_case keys
      const keys = Object.keys(p);
      for (const forbiddenLegacy of [
        'activity_id',
        'step_id',
        'language_level',
        'approved_cards_list',
        'support_type',
        'attemptIndex',
      ]) {
        assertCondition(
          !keys.includes(forbiddenLegacy),
          `V2.2 payload must NOT include legacy field "${forbiddenLegacy}"`
        );
      }
    }
  );

  // 2. Deterministic strategy mapping matches diversification order across attemptIndex 0..4
  await testCase(
    '2. Deterministic strategy selection preserves diversification cycle outside Gemini',
    async () => {
      const cards = ['السلام عليكم', 'صباح الخير'];
      assertCondition(
        selectDeterministicV2Strategy({
          attemptIndex: 0,
          communicationMode: 'لفظي',
          approvedCardsList: cards,
          allowRhythmicClozeForNonVerbal: false,
        }) === 'core_reduction',
        'index 0 -> core_reduction'
      );
      assertCondition(
        selectDeterministicV2Strategy({
          attemptIndex: 1,
          communicationMode: 'لفظي',
          approvedCardsList: cards,
          allowRhythmicClozeForNonVerbal: false,
        }) === 'rhythmic_cloze',
        'index 1 -> rhythmic_cloze for verbal mode'
      );
      assertCondition(
        selectDeterministicV2Strategy({
          attemptIndex: 2,
          communicationMode: 'لفظي',
          approvedCardsList: cards,
          allowRhythmicClozeForNonVerbal: false,
        }) === 'linguistic_modeling',
        'index 2 -> linguistic_modeling'
      );
      assertCondition(
        selectDeterministicV2Strategy({
          attemptIndex: 3,
          communicationMode: 'لفظي',
          approvedCardsList: cards,
          allowRhythmicClozeForNonVerbal: false,
        }) === 'linguistic_modeling',
        'index 3 -> linguistic_modeling'
      );
      assertCondition(
        selectDeterministicV2Strategy({
          attemptIndex: 4,
          communicationMode: 'لفظي',
          approvedCardsList: cards,
          allowRhythmicClozeForNonVerbal: false,
        }) === 'binary_choice_phrasing',
        'index 4 -> binary_choice_phrasing'
      );
    }
  );

  // 3. Visual/cards mode respects allowRhythmicClozeForNonVerbal policy flag
  await testCase(
    '3. Visual/cards mode blocks rhythmic_cloze when policy is false and allows it when policy is true',
    async () => {
      const blocked = buildConstrainedSimplifyPayload({
        activityId: 'greeting',
        variation: GREETING_VARIATION.variationId,
        step: GREETING_STEP_2,
        originalPrompt: GREETING_STEP_2.defaultPrompt,
        child: VISUAL_CHILD,
        attemptIndex: 1,
        previousPrompts: [],
        activeSessionPolicy: { allowRhythmicClozeForNonVerbal: false },
      });
      assertCondition(
        blocked.ready && blocked.selectedStrategy === 'linguistic_modeling',
        'rhythmic_cloze must switch to linguistic_modeling for visual/cards mode when policy=false'
      );

      const allowed = buildConstrainedSimplifyPayload({
        activityId: 'greeting',
        variation: GREETING_VARIATION.variationId,
        step: GREETING_STEP_2,
        originalPrompt: GREETING_STEP_2.defaultPrompt,
        child: VISUAL_CHILD,
        attemptIndex: 1,
        previousPrompts: [],
        activeSessionPolicy: { allowRhythmicClozeForNonVerbal: true },
      });
      assertCondition(
        allowed.ready &&
          allowed.selectedStrategy === 'rhythmic_cloze' &&
          allowed.payload.policyConfig.allowRhythmicClozeForNonVerbal === true,
        'rhythmic_cloze must be allowed and policyConfig sent as true when activeSessionPolicy enables it'
      );
    }
  );

  // 4. binary_choice_phrasing falls back to core_reduction when fewer than 2 distinct cards exist
  await testCase(
    '4. binary_choice_phrasing switches deterministically to core_reduction when fewer than 2 distinct approved cards exist',
    async () => {
      const singleCardStep: StepDefinition = {
        ...GREETING_STEP_2,
        cards: [GREETING_STEP_2.cards[0]],
      };
      const builtSingle = buildConstrainedSimplifyPayload({
        activityId: 'greeting',
        variation: GREETING_VARIATION.variationId,
        step: singleCardStep,
        originalPrompt: GREETING_STEP_2.defaultPrompt,
        child: VERBAL_CHILD,
        attemptIndex: 4,
        previousPrompts: [],
        activeSessionPolicy: { allowRhythmicClozeForNonVerbal: false },
      });
      assertCondition(
        builtSingle.ready && builtSingle.selectedStrategy === 'core_reduction',
        'Single card step must fall back from binary_choice_phrasing to core_reduction'
      );

      const duplicateCardStrategy = selectDeterministicV2Strategy({
        attemptIndex: 4,
        communicationMode: 'لفظي',
        approvedCardsList: ['السَّلَامُ عَلَيْكُمْ', 'السلام عليكم'],
        allowRhythmicClozeForNonVerbal: false,
      });
      assertCondition(
        duplicateCardStrategy === 'core_reduction',
        'Duplicate cards (differing only by diacritics) must fall back to core_reduction'
      );
    }
  );

  // 5. Missing child or invalid communication_mode skips Gemini completely (no synthetic defaults)
  await testCase(
    '5. Missing child, empty child_id, or non-official communication_mode blocks Gemini payload creation without fabricating defaults',
    async () => {
      const noChild = buildConstrainedSimplifyPayload({
        activityId: 'greeting',
        variation: GREETING_VARIATION.variationId,
        step: GREETING_STEP_2,
        originalPrompt: GREETING_STEP_2.defaultPrompt,
        child: null,
        attemptIndex: 0,
        previousPrompts: [],
        activeSessionPolicy: { allowRhythmicClozeForNonVerbal: false },
      });
      assertCondition(
        noChild.ready === false && noChild.reason === 'missing_child',
        'child=null must return ready=false (missing_child)'
      );

      const emptyIdChild = buildConstrainedSimplifyPayload({
        activityId: 'greeting',
        variation: GREETING_VARIATION.variationId,
        step: GREETING_STEP_2,
        originalPrompt: GREETING_STEP_2.defaultPrompt,
        child: { ...VERBAL_CHILD, child_id: '   ' },
        attemptIndex: 0,
        previousPrompts: [],
        activeSessionPolicy: { allowRhythmicClozeForNonVerbal: false },
      });
      assertCondition(
        emptyIdChild.ready === false && emptyIdChild.reason === 'missing_child',
        'Blank child_id must return ready=false'
      );

      const badModeChild = buildConstrainedSimplifyPayload({
        activityId: 'greeting',
        variation: GREETING_VARIATION.variationId,
        step: GREETING_STEP_2,
        originalPrompt: GREETING_STEP_2.defaultPrompt,
        child: {
          ...VERBAL_CHILD,
          communication_mode: 'invalid_mode' as ChildProfile['communication_mode'],
        },
        attemptIndex: 0,
        previousPrompts: [],
        activeSessionPolicy: { allowRhythmicClozeForNonVerbal: false },
      });
      assertCondition(
        badModeChild.ready === false &&
          badModeChild.reason === 'invalid_communication_mode',
        'Invalid communication_mode must return ready=false (invalid_communication_mode)'
      );
    }
  );

  // 6. Response resolution handles gemini_generated_rule_checked, duplicates, and unsafe Arabic text
  await testCase(
    '6. resolveV2SimplifyResponse accepts valid gemini_generated_rule_checked and falls back on duplicates or forbidden words',
    async () => {
      const okRes = resolveV2SimplifyResponse({
        data: {
          simplifiedPrompt: 'اِخْتَرْ بِطَاقَةَ السَّلَامْ.',
          linguisticChangeNote: 'اختصار التعليمة إلى فعل مباشر واسم البطاقة.',
          source: 'gemini_generated_rule_checked',
        },
        historyToBlock: ['صَبَاحُ الخَيْرِ يَا أَصْدِقَاءْ.'],
        fallbackPrompt: 'أَهْلاً بِكُمْ.',
        fallbackNote: 'صياغة احتياطية.',
        fallbackLabel: 'بديل آمن',
        selectedStrategyLabel: 'اختصار التعليمة المحورية (core_reduction)',
      });
      assertCondition(
        okRes.finalSource === 'gemini_generated_rule_checked' &&
          okRes.finalStatus === 'gemini_generated_rule_checked' &&
          !okRes.usedLocalFallback &&
          okRes.finalNote === 'اختصار التعليمة إلى فعل مباشر واسم البطاقة.',
        'Valid gemini_generated_rule_checked response must preserve source, status, and linguisticChangeNote'
      );

      // Duplicate (ignoring Tashkeel) must fall back locally
      const dupRes = resolveV2SimplifyResponse({
        data: {
          simplifiedPrompt: 'صباح الخير يا أصدقاء.',
          linguisticChangeNote: 'مكررة.',
          source: 'gemini_generated_rule_checked',
        },
        historyToBlock: ['صَبَاحُ الخَيْرِ يَا أَصْدِقَاءْ.'],
        fallbackPrompt: 'أَهْلاً بِكُمْ.',
        fallbackNote: 'صياغة احتياطية.',
        fallbackLabel: 'بديل آمن',
        selectedStrategyLabel: 'اختصار التعليمة المحورية (core_reduction)',
      });
      assertCondition(
        dupRes.usedLocalFallback &&
          dupRes.finalSource === 'fallback_safe' &&
          dupRes.finalStatus === 'fallback_used' &&
          dupRes.finalPrompt === 'أَهْلاً بِكُمْ.',
        'Duplicate response must fall back locally with fallback_safe'
      );

      // Forbidden word must fall back locally with rejected_by_filter
      const unsafeRes = resolveV2SimplifyResponse({
        data: {
          simplifiedPrompt: 'تَدْرِيبٌ لِعِلَاجِ التَّوَحُّدِ.',
          linguisticChangeNote: 'نص غير آمن.',
          source: 'gemini_generated_rule_checked',
        },
        historyToBlock: [],
        fallbackPrompt: 'أَهْلاً بِكُمْ.',
        fallbackNote: 'صياغة احتياطية.',
        fallbackLabel: 'بديل آمن',
        selectedStrategyLabel: 'اختصار التعليمة المحورية (core_reduction)',
      });
      assertCondition(
        unsafeRes.usedLocalFallback &&
          unsafeRes.finalSource === 'fallback_safe' &&
          unsafeRes.finalStatus === 'rejected_by_filter',
        'Unsafe Arabic output must be rejected and marked rejected_by_filter'
      );
    }
  );

  // 7. Verify App.tsx uses V2.2 contract & new UI note label, not legacy snake_case payload
  await testCase(
    '7. App.tsx uses V2.2 simplify helpers, handles gemini_generated_rule_checked, and displays «ملاحظة التغيير اللغوي»',
    async () => {
      const appSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/App.tsx'),
        'utf8'
      );
      assertCondition(
        appSrc.includes('buildConstrainedSimplifyPayload') &&
          appSrc.includes('resolveV2SimplifyResponse'),
        'App.tsx must use buildConstrainedSimplifyPayload and resolveV2SimplifyResponse'
      );
      assertCondition(
        !appSrc.includes('support_type:') &&
          !appSrc.includes('approved_cards_list:'),
        'App.tsx must no longer send legacy snake_case simplify payload'
      );
      assertCondition(
        appSrc.includes("gemini_generated_rule_checked"),
        'App.tsx must handle gemini_generated_rule_checked'
      );
      assertCondition(
        appSrc.includes('ملاحظة التغيير اللغوي') &&
          !appSrc.includes('الأساس العلمي للتبسيط التوليدي'),
        'App.tsx must replace «الأساس العلمي للتبسيط التوليدي» with «ملاحظة التغيير اللغوي»'
      );
    }
  );

  // 8. Verify no fabricated default language_level=1 for missing/invalid child or level
  await testCase(
    '8. validateChildLevelForSimplify and handleSimplifyWithGemini never invent language_level=1 and allow real-level fallback when only communication_mode is invalid',
    async () => {
      // Missing/blank child must be rejected with clear Arabic message
      for (const badChild of [
        null,
        undefined,
        { ...VISUAL_CHILD, child_id: '' },
        { ...VISUAL_CHILD, child_id: '   ' },
      ]) {
        const res = validateChildLevelForSimplify(badChild);
        assertCondition(
          res.allowed === false &&
            res.reason === 'missing_child' &&
            res.messageAr === INVALID_CHILD_FOR_SIMPLIFY_MESSAGE_AR,
          'Missing or blank child must return allowed=false (missing_child) with clear message'
        );
      }

      // Invalid language_level values must be rejected without inventing 1
      for (const badLevel of [0, 4, 1.5, NaN, null, undefined, '1']) {
        const res = validateChildLevelForSimplify({
          ...VISUAL_CHILD,
          language_level: badLevel as unknown as ChildProfile['language_level'],
        });
        assertCondition(
          res.allowed === false &&
            res.reason === 'invalid_language_level' &&
            res.messageAr === INVALID_CHILD_FOR_SIMPLIFY_MESSAGE_AR,
          `Invalid language_level=${String(badLevel)} must return allowed=false (invalid_language_level)`
        );
      }

      // Valid levels 1, 2, 3 must pass and preserve exact recorded value
      for (const validLevel of [1, 2, 3] as const) {
        const res = validateChildLevelForSimplify({
          ...VISUAL_CHILD,
          language_level: validLevel,
        });
        assertCondition(
          res.allowed === true && res.languageLevel === validLevel,
          `Valid language_level=${validLevel} must pass with exact value`
        );
      }

      // Valid child + valid level (2) + invalid communication_mode:
      // guard allows real level 2 for local fallback, while payload builder blocks Gemini
      const validLevelBadModeChild: ChildProfile = {
        ...VISUAL_CHILD,
        language_level: 2,
        communication_mode: 'invalid_mode' as ChildProfile['communication_mode'],
      };
      const guardRes = validateChildLevelForSimplify(validLevelBadModeChild);
      assertCondition(
        guardRes.allowed === true && guardRes.languageLevel === 2,
        'Valid child with level=2 and invalid communication_mode must preserve real fallback level 2'
      );
      const builtBadMode = buildConstrainedSimplifyPayload({
        activityId: 'greeting',
        variation: GREETING_VARIATION.variationId,
        step: GREETING_STEP_2,
        originalPrompt: GREETING_STEP_2.defaultPrompt,
        child: validLevelBadModeChild,
        attemptIndex: 0,
        previousPrompts: [],
        activeSessionPolicy: { allowRhythmicClozeForNonVerbal: false },
      });
      assertCondition(
        builtBadMode.ready === false &&
          builtBadMode.reason === 'invalid_communication_mode',
        'Invalid communication_mode must still skip Gemini when child and level are valid'
      );

      // Verify handleSimplifyWithGemini in src/App.tsx
      const appSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/App.tsx'),
        'utf8'
      );
      const startMarker = 'const handleSimplifyWithGemini = async () => {';
      const endMarker = '// Guard helper before opening ResponseLogModal';
      const startIdx = appSrc.indexOf(startMarker);
      const endIdx = appSrc.indexOf(endMarker);
      assertCondition(
        startIdx !== -1 && endIdx > startIdx,
        'Could not locate handleSimplifyWithGemini block in src/App.tsx'
      );
      const handlerSrc = appSrc.slice(startIdx, endIdx);

      assertCondition(
        !handlerSrc.includes('currentChild?.language_level || 1') &&
          !handlerSrc.includes('|| 1'),
        'handleSimplifyWithGemini must NOT contain fallback default || 1'
      );

      const guardIdx = handlerSrc.indexOf('validateChildLevelForSimplify(currentChild)');
      const fallbackCallIdx = handlerSrc.indexOf('getVariedFallbackPrompt(');
      const supportLevelIdx = handlerSrc.indexOf("setCurrentSupportLevel('تبسيط')");
      const promptBeforeIdx = handlerSrc.indexOf('setOriginalPromptBeforeAI(');
      const fetchIdx = handlerSrc.indexOf("fetch('/api/gemini/simplify'");
      assertCondition(
        guardIdx !== -1 &&
          fallbackCallIdx > guardIdx &&
          supportLevelIdx > guardIdx &&
          promptBeforeIdx > guardIdx &&
          fetchIdx > guardIdx,
        'validateChildLevelForSimplify must run BEFORE fallback generation, prompt state mutations, and Gemini fetch'
      );

      const earlyReturnSection = handlerSrc.slice(guardIdx, fallbackCallIdx);
      assertCondition(
        earlyReturnSection.includes('setIsSimplifying(false)') &&
          earlyReturnSection.includes('setStatusToast(childGuard.messageAr)') &&
          earlyReturnSection.includes('return;'),
        'Early invalid-child guard must reset isSimplifying=false, show clear toast, and return without changing current prompt'
      );
      assertCondition(
        handlerSrc.includes('const fallbackLevel = childGuard.languageLevel;'),
        'fallbackLevel must come strictly from childGuard.languageLevel'
      );
      assertCondition(
        handlerSrc.includes('finally {\n      setIsSimplifying(false);\n    }'),
        'handleSimplifyWithGemini must reset isSimplifying=false in finally block'
      );
    }
  );

  // 9. AI provider default (Anthropic Claude Sonnet 5.6), one-time migration, persistence, missing-key notice, and no frontend key/SDK
  await testCase(
    '9. AI provider defaults to Anthropic Claude Sonnet 5.6, migrates old defaults once, persists manual Gemini/Haiku choices, and keeps Anthropic SDK/keys out of frontend files',
    async () => {
      assertCondition(
        DEFAULT_AI_PROVIDER === 'anthropic' &&
          DEFAULT_CLAUDE_MODEL === 'claude-sonnet-5-6' &&
          DEFAULT_GEMINI_MODEL === 'gemini-3.8-flash',
        'Defaults must be Anthropic (claude-sonnet-5-6) and Gemini model must stay gemini-3.8-flash'
      );

      const store = new Map<string, string>();
      const prevWindow = (globalThis as { window?: unknown }).window;
      (globalThis as { window?: unknown }).window = {
        localStorage: {
          getItem: (k: string) => store.get(k) ?? null,
          setItem: (k: string, v: string) => {
            store.set(k, v);
          },
        },
      };

      try {
        // Fresh install -> Anthropic Claude Sonnet 5.6 default
        const initial = getSavedAIProviderConfig();
        assertCondition(
          initial.provider === 'anthropic' &&
            initial.model === 'claude-sonnet-5-6' &&
            store.get(AI_PROVIDER_STORAGE_KEYS.migratedToSonnetDefaultV2) === '1',
          `Fresh provider config must default to Anthropic Claude Sonnet 5.6, got ${JSON.stringify(initial)}`
        );

        // One-time migration from pre-v1 old Gemini default -> Sonnet 5.6
        store.clear();
        store.set(AI_PROVIDER_STORAGE_KEYS.provider, 'gemini');
        store.set(AI_PROVIDER_STORAGE_KEYS.model, 'gemini-3.8-flash');
        const migratedFromOldGemini = getSavedAIProviderConfig();
        assertCondition(
          migratedFromOldGemini.provider === 'anthropic' &&
            migratedFromOldGemini.model === 'claude-sonnet-5-6' &&
            store.get(AI_PROVIDER_STORAGE_KEYS.migratedToSonnetDefaultV2) === '1',
          `Old pre-v1 Gemini default must migrate to Anthropic Sonnet 5.6, got ${JSON.stringify(migratedFromOldGemini)}`
        );

        // One-time migration from v1 Haiku default -> Sonnet 5.6
        store.clear();
        store.set(AI_PROVIDER_STORAGE_KEYS.migratedToAnthropicDefaultV1, '1');
        store.set(AI_PROVIDER_STORAGE_KEYS.provider, 'anthropic');
        store.set(AI_PROVIDER_STORAGE_KEYS.model, 'claude-haiku-5-5');
        const migratedFromHaiku = getSavedAIProviderConfig();
        assertCondition(
          migratedFromHaiku.provider === 'anthropic' &&
            migratedFromHaiku.model === 'claude-sonnet-5-6' &&
            store.get(AI_PROVIDER_STORAGE_KEYS.migratedToSonnetDefaultV2) === '1',
          `Previous v1 Haiku default must migrate to Anthropic Sonnet 5.6, got ${JSON.stringify(migratedFromHaiku)}`
        );

        // Explicit manual Gemini choice made AFTER v1 migration is preserved during v2 migration
        store.clear();
        store.set(AI_PROVIDER_STORAGE_KEYS.migratedToAnthropicDefaultV1, '1');
        store.set(AI_PROVIDER_STORAGE_KEYS.provider, 'gemini');
        store.set(AI_PROVIDER_STORAGE_KEYS.model, 'gemini-3.8-flash');
        const preservedManualGemini = getSavedAIProviderConfig();
        assertCondition(
          preservedManualGemini.provider === 'gemini' &&
            preservedManualGemini.model === 'gemini-3.8-flash',
          `Manual Gemini selection after v1 must be preserved, got ${JSON.stringify(preservedManualGemini)}`
        );

        // Save Anthropic with unknown model -> normalized to claude-sonnet-5-6
        const savedClaudeDefault = saveAIProviderConfig({
          provider: 'anthropic',
          model: 'unknown-model',
        });
        assertCondition(
          savedClaudeDefault.provider === 'anthropic' &&
            savedClaudeDefault.model === 'claude-sonnet-5-6',
          'Anthropic without valid model must default to claude-sonnet-5-6'
        );

        // After v2 migration, manual selection of Haiku MUST persist on reload
        saveAIProviderConfig({ provider: 'anthropic', model: 'claude-haiku-5-5' });
        const reloadedHaiku = getSavedAIProviderConfig();
        assertCondition(
          reloadedHaiku.provider === 'anthropic' &&
            reloadedHaiku.model === 'claude-haiku-5-5' &&
            store.get(AI_PROVIDER_STORAGE_KEYS.provider) === 'anthropic' &&
            store.get(AI_PROVIDER_STORAGE_KEYS.model) === 'claude-haiku-5-5',
          `Manual Claude Haiku selection must persist in localStorage, got ${JSON.stringify(reloadedHaiku)}`
        );

        // Invalid stored provider after migration falls back to Anthropic Sonnet default
        store.set(AI_PROVIDER_STORAGE_KEYS.provider, 'invalid-provider');
        const normalizedInvalid = getSavedAIProviderConfig();
        assertCondition(
          normalizedInvalid.provider === 'anthropic' &&
            normalizedInvalid.model === 'claude-sonnet-5-6',
          'Invalid stored provider must normalize back to Anthropic Sonnet default'
        );

        // Payload includes provider and model
        const built = buildConstrainedSimplifyPayload({
          activityId: 'greeting',
          variation: GREETING_VARIATION.variationId,
          step: GREETING_STEP_2,
          originalPrompt: GREETING_STEP_2.defaultPrompt,
          child: VERBAL_CHILD,
          attemptIndex: 0,
          previousPrompts: [],
          activeSessionPolicy: { allowRhythmicClozeForNonVerbal: false },
          providerConfig: normalizeAIProviderConfig({
            provider: 'anthropic',
            model: 'claude-sonnet-5-6',
          }),
        });
        assertCondition(
          built.ready &&
            built.payload.provider === 'anthropic' &&
            built.payload.model === 'claude-sonnet-5-6',
          'Payload must include selected provider and model'
        );
      } finally {
        (globalThis as { window?: unknown }).window = prevWindow;
      }

      // Response resolution propagates missing-key message and provider/model metadata
      const resolvedMissingKey = resolveV2SimplifyResponse({
        data: {
          simplifiedPrompt: 'أَهْلاً بِكُمْ.',
          linguisticChangeNote: 'صياغة احتياطية.',
          source: 'fallback_safe',
          provider: 'anthropic',
          model: 'claude-sonnet-5-6',
          fallbackReason: 'missing_anthropic_key',
          message: 'مفتاح Anthropic Claude غير مضبوط.',
        },
        historyToBlock: [],
        fallbackPrompt: 'أَهْلاً بِكُمْ.',
        fallbackNote: 'صياغة احتياطية.',
        fallbackLabel: 'بديل آمن',
        selectedStrategyLabel: 'اختصار التعليمة المحورية (core_reduction)',
      });
      assertCondition(
        resolvedMissingKey.provider === 'anthropic' &&
          resolvedMissingKey.model === 'claude-sonnet-5-6' &&
          resolvedMissingKey.fallbackReason === 'missing_anthropic_key' &&
          resolvedMissingKey.serverMessage === 'مفتاح Anthropic Claude غير مضبوط.',
        'resolveV2SimplifyResponse must forward provider, model, fallbackReason, and serverMessage'
      );

      // Verify Anthropic SDK & API key never appear in frontend code
      for (const relPath of [
        'src/App.tsx',
        'src/components/ProfilesAndSettingsView.tsx',
        'src/services/simplifyRequestService.ts',
      ]) {
        const content = fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
        assertCondition(
          !content.includes('@anthropic-ai/sdk') &&
            !content.includes('process.env.ANTHROPIC_API_KEY') &&
            !content.includes('sk-ant-'),
          `Frontend file ${relPath} must never import @anthropic-ai/sdk or contain/read ANTHROPIC_API_KEY`
        );
      }

      const settingsSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/ProfilesAndSettingsView.tsx'),
        'utf8'
      );
      const claudeModelIds = CLAUDE_MODEL_OPTIONS.map((o) => o.id);
      assertCondition(
        claudeModelIds.includes('claude-haiku-5-5') &&
          claudeModelIds.includes('claude-sonnet-5-6') &&
          settingsSrc.includes('محرك التبسيط اللغوي — AI Provider') &&
          settingsSrc.includes('CLAUDE_MODEL_OPTIONS'),
        'ProfilesAndSettingsView must render the AI Provider section with Sonnet 5.6 and Haiku 5.5'
      );
    }
  );

  // 10. Classroom direct model switcher: defaults to Sonnet, labels, routing, persistence, sync, and missing-key block
  await testCase(
    '10. Classroom model switcher defaults to Claude Sonnet, maps short labels, updates next payload immediately, persists manual Gemini/Haiku choices, stays synced with Settings, and blocks switching to Claude when key is missing',
    async () => {
      // Short labels required in classroom UI
      assertCondition(
        getAIModelShortLabel({ provider: 'gemini', model: 'gemini-3.8-flash' }) ===
          'Gemini Flash' &&
          getAIModelShortLabel({ provider: 'anthropic', model: 'claude-haiku-5-5' }) ===
            'Claude Haiku' &&
          getAIModelShortLabel({ provider: 'anthropic', model: 'claude-sonnet-5-6' }) ===
            'Claude Sonnet',
        'Short labels must be Gemini Flash, Claude Haiku, and Claude Sonnet'
      );

      const store = new Map<string, string>();
      const prevWindow = (globalThis as { window?: unknown }).window;
      (globalThis as { window?: unknown }).window = {
        localStorage: {
          getItem: (k: string) => store.get(k) ?? null,
          setItem: (k: string, v: string) => {
            store.set(k, v);
          },
        },
      };

      try {
        // Default on first open is Anthropic Claude Sonnet
        let activeConfig = getSavedAIProviderConfig();
        assertCondition(
          activeConfig.provider === 'anthropic' &&
            activeConfig.model === 'claude-sonnet-5-6',
          'First open must default to Claude Sonnet (anthropic/claude-sonnet-5-6)'
        );

        // Default simplify payload routes to Anthropic Claude Sonnet
        const defaultPayload = buildConstrainedSimplifyPayload({
          activityId: 'greeting',
          variation: GREETING_VARIATION.variationId,
          step: GREETING_STEP_2,
          originalPrompt: GREETING_STEP_2.defaultPrompt,
          child: VERBAL_CHILD,
          attemptIndex: 0,
          previousPrompts: [],
          activeSessionPolicy: { allowRhythmicClozeForNonVerbal: false },
          providerConfig: activeConfig,
        });
        assertCondition(
          defaultPayload.ready &&
            defaultPayload.payload.provider === 'anthropic' &&
            defaultPayload.payload.model === 'claude-sonnet-5-6',
          'Default simplify payload must go to anthropic/claude-sonnet-5-6'
        );

        // Manual switch to Gemini succeeds and persists after reload
        const switchedGemini = selectAIProviderConfigWithAvailability(
          { provider: 'gemini', model: DEFAULT_GEMINI_MODEL },
          { geminiConfigured: true, claudeConfigured: false }
        );
        assertCondition(switchedGemini.ok === true, 'Manual Gemini selection must always succeed');
        if (switchedGemini.ok) activeConfig = switchedGemini.config;
        const reloadedGemini = getSavedAIProviderConfig();
        assertCondition(
          reloadedGemini.provider === 'gemini' &&
            reloadedGemini.model === DEFAULT_GEMINI_MODEL,
          'Manual Gemini choice must stay persisted across reloads'
        );

        // Blocking Claude activation when claudeConfigured is false keeps Gemini active & persisted
        const blockedSonnet = selectAIProviderConfigWithAvailability(
          { provider: 'anthropic', model: 'claude-sonnet-5-6' },
          { geminiConfigured: true, claudeConfigured: false }
        );
        assertCondition(
          blockedSonnet.ok === false &&
            blockedSonnet.error === CLAUDE_KEY_MISSING_SELECTION_ALERT_AR &&
            getSavedAIProviderConfig().provider === 'gemini',
          'Claude activation must be blocked with a clear Arabic alert when ANTHROPIC_API_KEY is missing'
        );

        // Also block when availability has not loaded (null)
        const blockedUnknown = selectAIProviderConfigWithAvailability(
          { provider: 'anthropic', model: 'claude-haiku-5-5' },
          null
        );
        assertCondition(
          blockedUnknown.ok === false,
          'Claude must not be re-activated before server confirms claudeConfigured=true'
        );

        // When claudeConfigured=true, switch to Claude Haiku -> reflected immediately & persists after reload
        const switchedHaiku = selectAIProviderConfigWithAvailability(
          { provider: 'anthropic', model: 'claude-haiku-5-5' },
          { geminiConfigured: true, claudeConfigured: true }
        );
        assertCondition(switchedHaiku.ok === true, 'Haiku selection must succeed when configured');
        if (switchedHaiku.ok) activeConfig = switchedHaiku.config;

        const payloadHaiku = buildConstrainedSimplifyPayload({
          activityId: 'greeting',
          variation: GREETING_VARIATION.variationId,
          step: GREETING_STEP_2,
          originalPrompt: GREETING_STEP_2.defaultPrompt,
          child: VERBAL_CHILD,
          attemptIndex: 1,
          previousPrompts: [],
          activeSessionPolicy: { allowRhythmicClozeForNonVerbal: false },
          providerConfig: activeConfig,
        });
        assertCondition(
          payloadHaiku.ready &&
            payloadHaiku.payload.provider === 'anthropic' &&
            payloadHaiku.payload.model === 'claude-haiku-5-5',
          'Next simplify payload must immediately use anthropic/claude-haiku-5-5'
        );

        const reloadedHaiku = getSavedAIProviderConfig();
        assertCondition(
          reloadedHaiku.provider === 'anthropic' &&
            reloadedHaiku.model === 'claude-haiku-5-5',
          'Claude Haiku manual selection must persist in localStorage after reload'
        );
      } finally {
        (globalThis as { window?: unknown }).window = prevWindow;
      }

      // Verify wiring & shared state sync in App.tsx and ProfilesAndSettingsView.tsx
      const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
      const settingsSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/ProfilesAndSettingsView.tsx'),
        'utf8'
      );
      assertCondition(
        appSrc.includes('تغيير النموذج') &&
          appSrc.includes('/api/ai-providers/status') &&
          appSrc.includes('getAIModelShortLabel(aiProviderConfig)') &&
          appSrc.includes('aiProviderConfig={aiProviderConfig}') &&
          appSrc.includes('aiProviderAvailability={aiProviderAvailability}') &&
          appSrc.includes('onChangeAIProviderConfig={handleChangeAIProviderConfig}') &&
          settingsSrc.includes('aiProviderConfig: controlledAiProviderConfig') &&
          settingsSrc.includes('onChangeAIProviderConfig'),
        'App.tsx and ProfilesAndSettingsView.tsx must share synced AI provider state and classroom switcher'
      );
    }
  );

  let passedCount = 0;
  for (const r of results) {
    if (r.passed) {
      passedCount += 1;
      console.log(`PASS: ${r.name}`);
    } else {
      console.error(`FAIL: ${r.name}\n  -> ${r.error}`);
    }
  }

  console.log(`\nV2.2 Simplify Client Summary: ${passedCount}/${results.length} passed`);
  if (passedCount !== results.length) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error('Unhandled test error:', err);
  process.exit(1);
});

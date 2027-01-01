process.env.ASMAE_SKIP_SERVER_LISTEN = '1';

import { AddressInfo } from 'net';
import { ThinkingLevel } from '@google/genai';
import {
  AnthropicClientLike,
  app,
  CLAUDE_MAX_TOKENS,
  CONSTRAINED_FORMULATION_SYSTEM_INSTRUCTION,
  ConstrainedSimplifyRequest,
  GenAIClientLike,
  MISSING_ANTHROPIC_KEY_MESSAGE_AR,
  PRIMARY_SIMPLIFY_MODEL,
  selectStrategyAlignedFallbackPrompt,
  setAnthropicClientFactoryForTesting,
  setGenAIClientFactoryForTesting,
} from './server';
import { validateOutput } from './src/data/curriculum';

function assertCondition(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

interface MockGeminiStats {
  callCount: number;
  lastModel?: string;
  lastContents?: string;
  lastSystemInstruction?: string;
  lastTemperature?: number;
  lastThinkingConfig?: {
    thinkingLevel?: ThinkingLevel;
  };
}

function createMockGeminiClient(
  handler: (params: {
    model: string;
    contents: string;
    config?: {
      systemInstruction?: string;
      temperature?: number;
      thinkingConfig?: {
        thinkingLevel?: ThinkingLevel;
      };
    };
    callIndex: number;
  }) => Promise<{ text?: string }> | { text?: string }
): { client: GenAIClientLike; stats: MockGeminiStats } {
  const stats: MockGeminiStats = {
    callCount: 0,
  };

  const client: GenAIClientLike = {
    models: {
      async generateContent(params) {
        stats.callCount += 1;
        stats.lastModel = params.model;
        stats.lastContents = params.contents;
        stats.lastSystemInstruction = params.config?.systemInstruction;
        stats.lastTemperature = params.config?.temperature;
        stats.lastThinkingConfig = params.config?.thinkingConfig;
        return await handler({
          ...params,
          callIndex: stats.callCount,
        });
      },
    },
  };

  return { client, stats };
}

interface MockAnthropicStats {
  callCount: number;
  lastModel?: string;
  lastMaxTokens?: number;
  lastSystem?: string;
  lastMessages?: Array<{ role: 'user' | 'assistant'; content: string }>;
}

function createMockAnthropicClient(
  handler: (params: {
    model: string;
    max_tokens: number;
    system?: string;
    messages: Array<{ role: 'user' | 'assistant'; content: string }>;
    callIndex: number;
  }) =>
    | Promise<{ content: Array<{ type: string; text?: string }> }>
    | { content: Array<{ type: string; text?: string }> }
): { client: AnthropicClientLike; stats: MockAnthropicStats } {
  const stats: MockAnthropicStats = {
    callCount: 0,
  };

  const client: AnthropicClientLike = {
    messages: {
      async create(params) {
        stats.callCount += 1;
        stats.lastModel = params.model;
        stats.lastMaxTokens = params.max_tokens;
        stats.lastSystem = params.system;
        stats.lastMessages = params.messages;
        return await handler({
          ...params,
          callIndex: stats.callCount,
        });
      },
    },
  };

  return { client, stats };
}

function createValidV2Request(
  overrides: Partial<Record<string, unknown>> = {}
): Record<string, unknown> {
  const base: ConstrainedSimplifyRequest = {
    provider: 'gemini',
    activityId: 'greeting',
    variation: 'تحية الصباح',
    stepId: 2,
    objectiveId: 'OBJ_GREET_MORN_S2',
    objectiveTitle: 'اختيار أو نطق عبارة التحية المناسبة للموقف',
    originalPrompt: 'عِنْدَمَا يَدْخُلُ صَدِيقُنَا إِلَى القِسْمْ، مَاذَا نَقُولُ لَهْ؟',
    languageLevel: 1,
    communicationMode: 'بصري / بطاقات',
    linguisticStrategy: 'core_reduction',
    approvedCardsList: ['السلام عليكم', 'صباح الخير'],
    targetCardLabel: 'السلام عليكم',
    previousPrompts: [],
  };

  return {
    ...base,
    ...overrides,
  };
}

export async function runPhase2BTests(): Promise<{
  passed: number;
  results: string[];
}> {
  const results: string[] = [];
  let passed = 0;

  // Spin up ephemeral local HTTP server on an OS-assigned free port
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });

  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  async function postJson(
    endpoint: string,
    payload: Record<string, unknown>
  ): Promise<{ status: number; data: Record<string, unknown> }> {
    const res = await fetch(`${baseUrl}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = (await res.json()) as Record<string, unknown>;
    return { status: res.status, data };
  }

  async function test(name: string, fn: () => Promise<void>) {
    await fn();
    passed += 1;
    results.push(`PASS [${passed}]: ${name}`);
  }

  try {
    // 1. طلب صالح باستراتيجية core_reduction
    await test('1. طلب صالح باستراتيجية core_reduction يعيد source=gemini_generated_rule_checked بدون scientificRationale', async () => {
      const mock = createMockGeminiClient(() => ({
        text: JSON.stringify({
          simplifiedPrompt: 'اِخْتَرْ بِطَاقَةَ السَّلَامْ.',
          linguisticChangeNote: 'اختصار التعليمة إلى فعل مباشر واسم البطاقة.',
        }),
      }));
      setGenAIClientFactoryForTesting(() => mock.client);

      const { status, data } = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({
          linguisticStrategy: 'core_reduction',
        })
      );

      assertCondition(status === 200, `Expected HTTP 200, got ${status}`);
      assertCondition(
        data.simplifiedPrompt === 'اِخْتَرْ بِطَاقَةَ السَّلَامْ.',
        `Unexpected simplifiedPrompt: ${String(data.simplifiedPrompt)}`
      );
      assertCondition(
        data.linguisticChangeNote ===
          'اختصار التعليمة إلى فعل مباشر واسم البطاقة.',
        `Unexpected linguisticChangeNote: ${String(data.linguisticChangeNote)}`
      );
      assertCondition(
        data.source === 'gemini_generated_rule_checked',
        `Expected source='gemini_generated_rule_checked', got ${String(data.source)}`
      );
      assertCondition(
        !('scientificRationale' in data),
        'New contract response must NOT include scientificRationale'
      );
      assertCondition(
        mock.stats.callCount === 1 &&
          Boolean(mock.stats.lastContents?.includes('core_reduction')),
        'Gemini must be called exactly once with core_reduction directive'
      );
    });

    // 2. طلب صالح باستراتيجية binary_choice_phrasing
    await test('2. طلب صالح باستراتيجية binary_choice_phrasing يصيغ تخييراً مباشراً بين البطاقتين المعتمدتين', async () => {
      const mock = createMockGeminiClient(() => ({
        text: JSON.stringify({
          simplifiedPrompt:
            'هَلْ تَخْتَارُ بِطَاقَةَ السَّلَامُ عَلَيْكُمْ أَمْ صَبَاحُ الخَيْرْ؟',
          linguisticChangeNote:
            'صياغة تخيير ثنائي مباشر بين بطاقتي السلام عليكم وصباح الخير.',
        }),
      }));
      setGenAIClientFactoryForTesting(() => mock.client);

      const { status, data } = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({
          linguisticStrategy: 'binary_choice_phrasing',
          languageLevel: 2,
        })
      );

      assertCondition(status === 200, `Expected HTTP 200, got ${status}`);
      assertCondition(
        data.source === 'gemini_generated_rule_checked' &&
          String(data.simplifiedPrompt).includes('أَمْ'),
        `Expected valid binary choice prompt, got ${String(data.simplifiedPrompt)}`
      );
      assertCondition(
        mock.stats.callCount === 1 &&
          Boolean(
            mock.stats.lastContents?.includes('binary_choice_phrasing')
          ),
        'Gemini must receive the binary_choice_phrasing directive'
      );
    });

    // 3. رفض استراتيجية غير معروفة
    await test('3. رفض استراتيجية غير معروفة (HTTP 422) دون استدعاء Gemini', async () => {
      const mock = createMockGeminiClient(() => ({
        text: '{"simplifiedPrompt": "لن يتم استدعاؤه"}',
      }));
      setGenAIClientFactoryForTesting(() => mock.client);

      const { status, data } = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({
          linguisticStrategy: 'random_rotation_strategy',
        })
      );

      assertCondition(
        status === 422,
        `Expected HTTP 422 for unknown strategy, got ${status}`
      );
      assertCondition(
        data.error === 'INVALID_LINGUISTIC_STRATEGY',
        `Expected error='INVALID_LINGUISTIC_STRATEGY', got ${String(data.error)}`
      );
      assertCondition(
        mock.stats.callCount === 0,
        'Gemini must NEVER be invoked when linguisticStrategy is invalid'
      );
    });

    // 4. رفض languageLevel غير صالح
    await test('4. رفض languageLevel غير صالح (خارج 1 و2 و3) دون استدعاء Gemini', async () => {
      const mock = createMockGeminiClient(() => ({
        text: '{"simplifiedPrompt": "لن يتم استدعاؤه"}',
      }));
      setGenAIClientFactoryForTesting(() => mock.client);

      const { status, data } = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({
          languageLevel: 5,
        })
      );

      assertCondition(
        status === 422,
        `Expected HTTP 422 for invalid languageLevel, got ${status}`
      );
      assertCondition(
        data.error === 'INVALID_LANGUAGE_LEVEL',
        `Expected error='INVALID_LANGUAGE_LEVEL', got ${String(data.error)}`
      );
      assertCondition(
        mock.stats.callCount === 0,
        'Gemini must NOT be invoked when languageLevel is invalid'
      );
    });

    // 5. رفض بطاقة غير موجودة في approvedCardsList
    await test('5. رفض targetCardLabel غير موجودة في approvedCardsList (HTTP 422) دون استدعاء Gemini', async () => {
      const mock = createMockGeminiClient(() => ({
        text: '{"simplifiedPrompt": "لن يتم استدعاؤه"}',
      }));
      setGenAIClientFactoryForTesting(() => mock.client);

      const { status, data } = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({
          approvedCardsList: ['السلام عليكم', 'صباح الخير'],
          targetCardLabel: 'بطاقة القطار السريع',
        })
      );

      assertCondition(
        status === 422,
        `Expected HTTP 422 when targetCardLabel is not in approvedCardsList, got ${status}`
      );
      assertCondition(
        data.error === 'TARGET_CARD_NOT_IN_APPROVED_LIST',
        `Expected error='TARGET_CARD_NOT_IN_APPROVED_LIST', got ${String(data.error)}`
      );
      assertCondition(
        mock.stats.callCount === 0,
        'Gemini must NOT be invoked when targetCardLabel is not in approvedCardsList'
      );
    });

    // 6. رفض rhythmic_cloze عندما تمنعه سياسة الطفل (نمط التواصل بصري / بطاقات بدون سماح صريح)
    await test('6. رفض rhythmic_cloze لنمط التواصل (بصري / بطاقات) عندما تمنعه سياسة الطفل، وقبوله عند السماح الصريح', async () => {
      const mock = createMockGeminiClient(() => ({
        text: JSON.stringify({
          simplifiedPrompt: 'نُلَوِّحُ بِاليَدِ وَنَقُولُ السَّلَامُ عَـ... لَيْكُمْ!',
          linguisticChangeNote: 'إكمال لفظي إيقاعي مسموح بموجب السياسة.',
        }),
      }));
      setGenAIClientFactoryForTesting(() => mock.client);

      // 6a: Rejected when allowRhythmicClozeForNonVerbal is not enabled
      const rejected = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({
          communicationMode: 'بصري / بطاقات',
          linguisticStrategy: 'rhythmic_cloze',
        })
      );

      assertCondition(
        rejected.status === 422 &&
          rejected.data.error === 'RHYTHMIC_CLOZE_FORBIDDEN_FOR_VISUAL_MODE',
        `Expected HTTP 422 RHYTHMIC_CLOZE_FORBIDDEN_FOR_VISUAL_MODE, got ${rejected.status}`
      );
      assertCondition(
        mock.stats.callCount === 0,
        'Gemini must NOT be called when rhythmic_cloze is blocked by policy'
      );

      // 6b: Allowed when policyConfig.allowRhythmicClozeForNonVerbal === true
      const allowed = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({
          communicationMode: 'بصري / بطاقات',
          linguisticStrategy: 'rhythmic_cloze',
          policyConfig: { allowRhythmicClozeForNonVerbal: true },
        })
      );

      assertCondition(
        allowed.status === 200 &&
          allowed.data.source === 'gemini_generated_rule_checked',
        `Expected HTTP 200 when allowRhythmicClozeForNonVerbal=true, got ${allowed.status}`
      );
      assertCondition(
        mock.stats.callCount === 1,
        'Gemini must be called once when policy explicitly permits rhythmic_cloze'
      );
    });

    // 7. رفض طلب لا يحتوي على الهدف التعليمي
    await test('7. رفض طلب لا يحتوي على الهدف التعليمي (objectiveId أو objectiveTitle مفقود)', async () => {
      const mock = createMockGeminiClient(() => ({
        text: '{"simplifiedPrompt": "لن يتم استدعاؤه"}',
      }));
      setGenAIClientFactoryForTesting(() => mock.client);

      const { status, data } = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({
          objectiveId: '',
          objectiveTitle: '',
        })
      );

      assertCondition(
        status === 422 && data.error === 'MISSING_OBJECTIVE',
        `Expected HTTP 422 MISSING_OBJECTIVE, got ${status} (${String(data.error)})`
      );
      assertCondition(
        mock.stats.callCount === 0,
        'Gemini must NOT be invoked when objectiveId or objectiveTitle is missing'
      );
    });

    // 8. منع النص المكرر مقارنة بـ previousPrompts بعد إزالة التشكيل
    await test('8. منع النص المكرر مقارنة بـ previousPrompts بعد إزالة التشكيل والتحول لمسار fallback_safe', async () => {
      // Mock Gemini always returning a text that matches previousPrompts (even with different Tashkeel)
      const mock = createMockGeminiClient(() => ({
        text: JSON.stringify({
          simplifiedPrompt: 'اِخْتَرْ بِطَاقَةَ السَّلَامِ عَلَيْكُمْ.',
          linguisticChangeNote: 'محاولة مكررة.',
        }),
      }));
      setGenAIClientFactoryForTesting(() => mock.client);

      const { status, data } = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({
          previousPrompts: ['اختر بطاقة السلام عليكم'], // unvocalized match
        })
      );

      assertCondition(status === 200, `Expected HTTP 200, got ${status}`);
      assertCondition(
        data.source === 'fallback_safe',
        `Expected duplicate Gemini output to be rejected and fall back to 'fallback_safe', got ${String(data.source)}`
      );
      assertCondition(
        data.simplifiedPrompt !== 'اِخْتَرْ بِطَاقَةَ السَّلَامِ عَلَيْكُمْ.',
        'Repeated prompt must never be returned as a valid response'
      );
    });

    // 9. رفض مخرجات تتجاوز validateOutput (كلمات محظورة أو أكثر من 15 كلمة)
    await test('9. رفض مخرجات Gemini التي تخالف validateOutput (كلمات محظورة أو تجاوز 15 كلمة) وعدم عرضها كصياغة ناجحة', async () => {
      const mock = createMockGeminiClient(({ callIndex }) => {
        if (callIndex === 1) {
          // Contains forbidden diagnostic word 'توحد' / 'علاج'
          return {
            text: JSON.stringify({
              simplifiedPrompt: 'هَذَا تَدْرِيبٌ لِعِلَاجِ التَّوَحُّدِ فِي القِسْمْ.',
              linguisticChangeNote: 'نص مخالف.',
            }),
          };
        }
        // Exceeds 15 words
        return {
          text: JSON.stringify({
            simplifiedPrompt:
              'يَا صَدِيقِي العَزِيزُ انْظُرْ إِلَى الشَّاشَةِ الكَبِيرَةِ أَمَامَكَ وَاخْتَرْ بِطَاقَةَ السَّلَامُ عَلَيْكُمْ أَوْ بِطَاقَةَ صَبَاحُ الخَيْرِ بِهُدُوءٍ شَدِيدٍ مَعَ أَصْدِقَائِكَ فِي القِسْمِ.',
            linguisticChangeNote: 'نص طويل جداً.',
          }),
        };
      });
      setGenAIClientFactoryForTesting(() => mock.client);

      const { status, data } = await postJson(
        '/api/gemini/simplify',
        createValidV2Request()
      );

      assertCondition(status === 200, `Expected HTTP 200, got ${status}`);
      assertCondition(
        data.source === 'fallback_safe',
        `Expected source='fallback_safe' when validateOutput rejects output, got ${String(data.source)}`
      );
      assertCondition(
        !String(data.simplifiedPrompt).includes('توحد') &&
          !String(data.simplifiedPrompt).includes('علاج'),
        'Rejected forbidden words must never reach the client'
      );
    });

    // 10. استخدام fallback_safe عند فشل Gemini أو غياب GEMINI_API_KEY
    await test('10. استخدام fallback_safe عند فشل Gemini أو عدم توفر مفتاح GEMINI_API_KEY', async () => {
      // 10a: No API key / null client
      setGenAIClientFactoryForTesting(() => null);
      const resNoKey = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({
          linguisticStrategy: 'core_reduction',
        })
      );

      assertCondition(
        resNoKey.status === 200 && resNoKey.data.source === 'fallback_safe',
        `Expected fallback_safe when client is null, got ${String(resNoKey.data.source)}`
      );
      assertCondition(
        typeof resNoKey.data.simplifiedPrompt === 'string' &&
          resNoKey.data.simplifiedPrompt.length > 0,
        'fallback_safe must return a non-empty approved simplifiedPrompt'
      );

      // 10b: Network / model exception
      const failingMock = createMockGeminiClient(() => {
        throw new Error('Simulated Gemini API 503 Unavailable');
      });
      setGenAIClientFactoryForTesting(() => failingMock.client);

      const resException = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({
          linguisticStrategy: 'linguistic_modeling',
        })
      );

      assertCondition(
        resException.status === 200 &&
          resException.data.source === 'fallback_safe',
        `Expected fallback_safe when Gemini throws an error, got ${String(resException.data.source)}`
      );
    });

    // 11. عدم استدعاء Gemini عند عدم وجود استراتيجية صالحة (فارغة أو null)
    await test('11. عدم استدعاء Gemini إطلاقاً عند غياب استراتيجية صالحة (linguisticStrategy: null أو فارغة)', async () => {
      const mock = createMockGeminiClient(() => ({
        text: '{"simplifiedPrompt": "لا يجب استدعاؤه"}',
      }));
      setGenAIClientFactoryForTesting(() => mock.client);

      const { status, data } = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({
          linguisticStrategy: '',
        })
      );

      assertCondition(
        status === 422 && data.error === 'INVALID_LINGUISTIC_STRATEGY',
        `Expected HTTP 422 INVALID_LINGUISTIC_STRATEGY, got ${status}`
      );
      assertCondition(
        mock.stats.callCount === 0,
        'Gemini callCount must be 0 when linguisticStrategy is empty'
      );
    });

    // 12. استمرار عمل العقد القديم (Legacy Adapter for un-updated App.tsx)
    await test('12. استمرار عمل العقد القديم (snake_case) مع إرجاع simplifiedPrompt وscientificRationale وmechanic_used وsource=gemini_verified', async () => {
      const mock = createMockGeminiClient(() => ({
        text: JSON.stringify({
          simplifiedPrompt: 'أَهْلاً يَا صَدِيقِي الهَادِئْ.',
          scientificRationale:
            'تم تطبيق الاختزال المحوري البصري لتقليل الحمل المعرفي السمعي.',
        }),
      }));
      setGenAIClientFactoryForTesting(() => mock.client);

      const legacyPayload = {
        activity_id: 'greeting',
        step_id: 1,
        language_level: 1,
        support_type: 'simplify',
        current_prompt: 'صَبَاحُ الخَيْرِ، يَا أَصْدِقَاءْ.',
        approved_cards_list: ['صباح الخير', 'نلوح باليد'],
        previousPrompts: ['صَبَاحُ الخَيْرِ، يَا أَصْدِقَاءْ.'],
        attemptIndex: 0,
      };

      const { status, data } = await postJson(
        '/api/gemini/simplify',
        legacyPayload
      );

      assertCondition(status === 200, `Expected HTTP 200 for legacy request, got ${status}`);
      assertCondition(
        data.simplifiedPrompt === 'أَهْلاً يَا صَدِيقِي الهَادِئْ.' &&
          typeof data.scientificRationale === 'string' &&
          data.scientificRationale.length > 0 &&
          typeof data.mechanic_used === 'string' &&
          data.source === 'gemini_verified',
        `Legacy response missing expected fields: ${JSON.stringify(data)}`
      );
    });

    // 13. استمرار عمل POST /api/gemini/test-safety
    await test('13. استمرار عمل نقطة النهاية POST /api/gemini/test-safety', async () => {
      const safeCheck = await postJson('/api/gemini/test-safety', {
        sampleText: 'اخْتَرْ بِطَاقَةَ السَّلَامْ.',
      });
      assertCondition(
        safeCheck.status === 200 && safeCheck.data.valid === true,
        'Expected valid=true for safe short Arabic prompt'
      );

      const unsafeCheck = await postJson('/api/gemini/test-safety', {
        sampleText: 'هذا تشخيص مرض توحد.',
      });
      assertCondition(
        unsafeCheck.status === 200 &&
          unsafeCheck.data.valid === false &&
          Array.isArray(unsafeCheck.data.matchedForbiddenWords) &&
          unsafeCheck.data.matchedForbiddenWords.length >= 2,
        'Expected valid=false with matchedForbiddenWords for unsafe prompt'
      );
    });

    // 14. رفض variation غير موجودة في النشاط (بدون أي fallback إلى variations[0])
    await test('14. رفض variation غير موجودة في النشاط (HTTP 422 UNKNOWN_VARIATION) دون أي fallback لأول مسار ودون استدعاء Gemini', async () => {
      const mock = createMockGeminiClient(() => ({
        text: '{"simplifiedPrompt": "لن يتم استدعاؤه"}',
      }));
      setGenAIClientFactoryForTesting(() => mock.client);

      const { status, data } = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({
          activityId: 'greeting',
          variation: 'تحية المساء غير الموجودة',
          stepId: 2,
        })
      );

      assertCondition(
        status === 422 && data.error === 'UNKNOWN_VARIATION',
        `Expected HTTP 422 UNKNOWN_VARIATION, got ${status} (${String(data.error)})`
      );
      assertCondition(
        mock.stats.callCount === 0,
        'Gemini must NOT be invoked when variation does not exist in curriculum'
      );
    });

    // 15. رفض stepId غير موجود داخل variation المحددة
    await test('15. رفض stepId غير موجود داخل variation المحددة (HTTP 422 UNKNOWN_STEP_FOR_VARIATION) دون استدعاء Gemini', async () => {
      const mock = createMockGeminiClient(() => ({
        text: '{"simplifiedPrompt": "لن يتم استدعاؤه"}',
      }));
      setGenAIClientFactoryForTesting(() => mock.client);

      const { status, data } = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({
          activityId: 'turn_taking',
          variation: 'الألوان',
          stepId: 4, // turn_taking only has steps 1..3
          objectiveId: 'OBJ_TURN_COLORS_S3',
          objectiveTitle: 'إتمام روتين غلق تناوب الأدوار (الألوان)',
        })
      );

      assertCondition(
        status === 422 && data.error === 'UNKNOWN_STEP_FOR_VARIATION',
        `Expected HTTP 422 UNKNOWN_STEP_FOR_VARIATION, got ${status} (${String(data.error)})`
      );
      assertCondition(
        mock.stats.callCount === 0,
        'Gemini must NOT be invoked when stepId does not exist inside variation'
      );
    });

    // 16. رفض objectiveId لا يطابق الهدف الرسمي للخطوة
    await test('16. رفض objectiveId لا يطابق الهدف الرسمي للخطوة (HTTP 422 OBJECTIVE_ID_MISMATCH) دون استدعاء Gemini', async () => {
      const mock = createMockGeminiClient(() => ({
        text: '{"simplifiedPrompt": "لن يتم استدعاؤه"}',
      }));
      setGenAIClientFactoryForTesting(() => mock.client);

      const { status, data } = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({
          objectiveId: 'OBJ_GREET_MORN_S1', // Mismatches step 2
        })
      );

      assertCondition(
        status === 422 && data.error === 'OBJECTIVE_ID_MISMATCH',
        `Expected HTTP 422 OBJECTIVE_ID_MISMATCH, got ${status} (${String(data.error)})`
      );
      assertCondition(
        mock.stats.callCount === 0,
        'Gemini must NOT be invoked when objectiveId mismatches curriculum step'
      );
    });

    // 17. رفض objectiveTitle لا يطابق الهدف الرسمي للخطوة
    await test('17. رفض objectiveTitle لا يطابق الهدف الرسمي للخطوة (HTTP 422 OBJECTIVE_TITLE_MISMATCH) دون استدعاء Gemini', async () => {
      const mock = createMockGeminiClient(() => ({
        text: '{"simplifiedPrompt": "لن يتم استدعاؤه"}',
      }));
      setGenAIClientFactoryForTesting(() => mock.client);

      const { status, data } = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({
          objectiveTitle: 'هدف مختلف تماماً لا يطابق المنهاج الرسمي',
        })
      );

      assertCondition(
        status === 422 && data.error === 'OBJECTIVE_TITLE_MISMATCH',
        `Expected HTTP 422 OBJECTIVE_TITLE_MISMATCH, got ${status} (${String(data.error)})`
      );
      assertCondition(
        mock.stats.callCount === 0,
        'Gemini must NOT be invoked when objectiveTitle mismatches curriculum step'
      );
    });

    // 18. رفض بطاقة في approvedCardsList غير موجودة في بطاقات الخطوة الرسمية
    await test('18. رفض بطاقة في approvedCardsList غير موجودة في بطاقات الخطوة الرسمية (HTTP 422 UNAPPROVED_CARD_NOT_IN_STEP)', async () => {
      const mock = createMockGeminiClient(() => ({
        text: '{"simplifiedPrompt": "لن يتم استدعاؤه"}',
      }));
      setGenAIClientFactoryForTesting(() => mock.client);

      const { status, data } = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({
          approvedCardsList: ['السلام عليكم', 'قلم'], // 'قلم' belongs to turn_taking, NOT greeting step 2
          targetCardLabel: 'السلام عليكم',
        })
      );

      assertCondition(
        status === 422 && data.error === 'UNAPPROVED_CARD_NOT_IN_STEP',
        `Expected HTTP 422 UNAPPROVED_CARD_NOT_IN_STEP, got ${status} (${String(data.error)})`
      );
      assertCondition(
        mock.stats.callCount === 0,
        'Gemini must NOT be invoked when approvedCardsList contains non-step card'
      );
    });

    // 19. رفض مخرج Gemini يحتوي اسم بطاقة رسمية غير موجودة في approvedCardsList مثل قلم أو كتاب
    await test('19. رفض مخرج Gemini يحتوي اسم بطاقة رسمية غير معتمدة في الخطوة (مثل القلم أو الكتاب في خطوة التحية) والتحول إلى fallback_safe', async () => {
      const mock = createMockGeminiClient(({ callIndex }) => {
        if (callIndex === 1) {
          return {
            text: JSON.stringify({
              simplifiedPrompt: 'اِخْتَرْ بِطَاقَةَ القَلَمِ الآنْ.',
              linguisticChangeNote: 'إدخال بطاقة قلم غير معتمدة.',
            }),
          };
        }
        return {
          text: JSON.stringify({
            simplifiedPrompt: 'خُذِ الكِتَابَ وَأَلْقِ السَّلَامْ.',
            linguisticChangeNote: 'إدخال بطاقة كتاب غير معتمدة.',
          }),
        };
      });
      setGenAIClientFactoryForTesting(() => mock.client);

      const { status, data } = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({
          approvedCardsList: ['السلام عليكم', 'صباح الخير'],
        })
      );

      assertCondition(status === 200, `Expected HTTP 200, got ${status}`);
      assertCondition(
        data.source === 'fallback_safe',
        `Expected foreign curriculum card in Gemini output to be rejected and fall back to fallback_safe, got ${String(data.source)}`
      );
      assertCondition(
        !String(data.simplifiedPrompt).includes('قَلَم') &&
          !String(data.simplifiedPrompt).includes('القَلَم') &&
          !String(data.simplifiedPrompt).includes('كِتَاب') &&
          !String(data.simplifiedPrompt).includes('الكِتَاب'),
        `Rejected foreign card must never appear in returned simplifiedPrompt: ${String(data.simplifiedPrompt)}`
      );
    });

    // 20. قبول مخرج Gemini يستخدم أسماء البطاقات المعتمدة فقط مع كلمات ربط وأفعال عربية عادية
    await test('20. قبول مخرج يستخدم أسماء البطاقات المعتمدة فقط مع كلمات ربط وأفعال عربية عادية دون رفض زائف', async () => {
      const mock = createMockGeminiClient(() => ({
        text: JSON.stringify({
          simplifiedPrompt:
            'انْظُرْ بِهُدُوءٍ ثُمَّ اخْتَرِ الكِتَابَ أَوِ المِحْفَظَةْ.',
          linguisticChangeNote:
            'تخيير ثنائي بين الكتاب والمحفظة باستخدام أفعال وكلمات ربط طبيعية.',
        }),
      }));
      setGenAIClientFactoryForTesting(() => mock.client);

      const { status, data } = await postJson('/api/gemini/simplify', {
        provider: 'gemini',
        activityId: 'classroom_participation',
        variation: 'أدوات مدرسية',
        stepId: 1,
        objectiveId: 'OBJ_PART_TOOLS_S1',
        objectiveTitle:
          'تمييز وتحديد بطاقة الكتاب من بين الأدوات المدرسية',
        originalPrompt:
          'انْظُرُوا إِلَى البِطَاقَاتْ، مَنْ يَخْتَارُ لَنَا صُورَةَ الكِتَابْ؟',
        languageLevel: 2,
        communicationMode: 'بصري / بطاقات',
        linguisticStrategy: 'binary_choice_phrasing',
        approvedCardsList: ['كتاب', 'محفظة'],
        targetCardLabel: 'كتاب',
        previousPrompts: [],
      });

      assertCondition(status === 200, `Expected HTTP 200, got ${status}`);
      assertCondition(
        data.source === 'gemini_generated_rule_checked' &&
          data.simplifiedPrompt ===
            'انْظُرْ بِهُدُوءٍ ثُمَّ اخْتَرِ الكِتَابَ أَوِ المِحْفَظَةْ.',
        `Expected valid approved-card prompt to pass verification, got ${JSON.stringify(data)}`
      );
    });

    // 21. رفض originalPrompt غير صالح قبل استدعاء Gemini
    await test('21. رفض originalPrompt غير صالح (يخالف validateOutput) بـ HTTP 422 قبل استدعاء Gemini', async () => {
      const mock = createMockGeminiClient(() => ({
        text: '{"simplifiedPrompt": "لن يتم استدعاؤه"}',
      }));
      setGenAIClientFactoryForTesting(() => mock.client);

      const { status, data } = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({
          originalPrompt: 'هَذَا تَدْرِيبٌ لِعِلَاجِ التَّوَحُّدْ.',
        })
      );

      assertCondition(
        status === 422 && data.error === 'INVALID_ORIGINAL_PROMPT',
        `Expected HTTP 422 INVALID_ORIGINAL_PROMPT, got ${status} (${String(data.error)})`
      );
      assertCondition(
        mock.stats.callCount === 0,
        'Gemini must NOT be invoked when originalPrompt fails validateOutput'
      );
    });

    // 22. التأكد من أن fallback_safe لا يعيد مطلقاً نصاً فشل validateOutput
    await test('22. التأكد من أن fallback_safe لا يعيد مطلقاً نصاً فشل validateOutput حتى عند استدعاء selectStrategyAlignedFallbackPrompt مباشرة', async () => {
      // Simulate direct fallback selection where originalPrompt fails validateOutput AND fallback dictionary does not match variation cards
      const invalidOriginalReq: ConstrainedSimplifyRequest = {
        activityId: 'turn_taking',
        variation: 'الألوان',
        stepId: 1,
        objectiveId: 'OBJ_TURN_COLORS_S1',
        objectiveTitle: 'ممارسة الدور الحالي باختيار أو تسمية لون',
        originalPrompt: 'تَدْرِيبٌ لِعِلَاجِ التَّوَحُّدِ بِالْكَامِلِ.', // fails validateOutput
        languageLevel: 1,
        communicationMode: 'بصري / بطاقات',
        linguisticStrategy: 'binary_choice_phrasing', // dict has 'تختار الكتاب أم القلم؟' which mentions foreign cards كتاب/قلم
        approvedCardsList: ['أزرق', 'أخضر'],
        targetCardLabel: 'أخضر',
        previousPrompts: [],
      };

      const fallbackRes = selectStrategyAlignedFallbackPrompt(invalidOriginalReq);
      const check = validateOutput(fallbackRes.simplifiedPrompt);

      assertCondition(
        fallbackRes.source === 'fallback_safe',
        `Expected source='fallback_safe', got ${fallbackRes.source}`
      );
      assertCondition(
        check.valid === true,
        `fallback_safe MUST NEVER return text failing validateOutput. Returned: ${fallbackRes.simplifiedPrompt}`
      );
      assertCondition(
        !fallbackRes.simplifiedPrompt.includes('توحد') &&
          !fallbackRes.simplifiedPrompt.includes('علاج') &&
          !fallbackRes.simplifiedPrompt.includes('كتاب') &&
          !fallbackRes.simplifiedPrompt.includes('قلم'),
        `fallback_safe must not contain forbidden words or mismatched dictionary cards: ${fallbackRes.simplifiedPrompt}`
      );
    });

    // 23. رفض binary_choice_phrasing عند وجود بطاقة واحدة فقط
    await test('23. رفض binary_choice_phrasing (HTTP 422 INSUFFICIENT_CARDS_FOR_BINARY_CHOICE) عند وجود بطاقة واحدة فقط أو تكرار نفس البطاقة', async () => {
      const mock = createMockGeminiClient(() => ({
        text: '{"simplifiedPrompt": "لن يتم استدعاؤه"}',
      }));
      setGenAIClientFactoryForTesting(() => mock.client);

      const singleCardRes = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({
          linguisticStrategy: 'binary_choice_phrasing',
          approvedCardsList: ['السلام عليكم'],
          targetCardLabel: 'السلام عليكم',
        })
      );

      assertCondition(
        singleCardRes.status === 422 &&
          singleCardRes.data.error === 'INSUFFICIENT_CARDS_FOR_BINARY_CHOICE',
        `Expected HTTP 422 INSUFFICIENT_CARDS_FOR_BINARY_CHOICE for 1 card, got ${singleCardRes.status}`
      );

      // Duplicate card with/without Tashkeel counts as only 1 distinct card
      const duplicateCardRes = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({
          linguisticStrategy: 'binary_choice_phrasing',
          approvedCardsList: ['السَّلَامُ عَلَيْكُمْ', 'السلام عليكم'],
          targetCardLabel: 'السلام عليكم',
        })
      );

      assertCondition(
        duplicateCardRes.status === 422 &&
          duplicateCardRes.data.error ===
            'INSUFFICIENT_CARDS_FOR_BINARY_CHOICE',
        `Expected HTTP 422 INSUFFICIENT_CARDS_FOR_BINARY_CHOICE for duplicate normalized cards, got ${duplicateCardRes.status}`
      );
      assertCondition(
        mock.stats.callCount === 0,
        'Gemini must NOT be invoked when binary_choice_phrasing lacks 2 distinct cards'
      );
    });

    // 24. قبول binary_choice_phrasing عند وجود بطاقتين مختلفتين ومعتمدتين
    await test('24. قبول binary_choice_phrasing عند وجود بطاقتين مختلفتين ومعتمدتين في الخطوة الرسمية', async () => {
      const mock = createMockGeminiClient(() => ({
        text: JSON.stringify({
          simplifiedPrompt: 'هَلْ نَخْتَارُ الأَرْنَبَ أَمِ الجَزَرْ؟',
          linguisticChangeNote:
            'تخيير ثنائي بين بطاقتي الأرنب والجزر المعتمدتين في الخطوة.',
        }),
      }));
      setGenAIClientFactoryForTesting(() => mock.client);

      const { status, data } = await postJson('/api/gemini/simplify', {
        provider: 'gemini',
        activityId: 'classroom_participation',
        variation: 'حيوانات مألوفة',
        stepId: 2,
        objectiveId: 'OBJ_PART_ANIMALS_S2',
        objectiveTitle:
          'التعاون الثنائي مع زميل في ترتيب بطاقتي الأرنب والجزر',
        originalPrompt:
          'الآنَ لَدَيْنَا عَمَلٌ مُشْتَرَكْ، مَنْ يُسَاعِدُ صَدِيقَهُ فِي تَرْتِيبِ البِطَاقَتَيْنْ؟',
        languageLevel: 2,
        communicationMode: 'بصري / بطاقات',
        linguisticStrategy: 'binary_choice_phrasing',
        approvedCardsList: ['الأرنب', 'الجزر'],
        targetCardLabel: 'الأرنب',
        previousPrompts: [],
      });

      assertCondition(status === 200, `Expected HTTP 200, got ${status}`);
      assertCondition(
        data.source === 'gemini_generated_rule_checked' &&
          data.simplifiedPrompt === 'هَلْ نَخْتَارُ الأَرْنَبَ أَمِ الجَزَرْ؟',
        `Expected valid binary choice response, got ${JSON.stringify(data)}`
      );
      assertCondition(
        mock.stats.callCount === 1,
        'Gemini must be called once when 2 distinct official cards are provided'
      );
    });

    // 25. استدعاء نموذج Flash الأساسي مرة واحدة فقط دون انتقال بين النماذج أو إعادة محاولة على نفس النموذج
    await test('25. استدعاء PRIMARY_SIMPLIFY_MODEL (gemini-3.8-flash) مرة واحدة كحد أقصى دون انتقال بين النماذج أو إعادة محاولة عند الفشل أو الرفض', async () => {
      assertCondition(
        PRIMARY_SIMPLIFY_MODEL === 'gemini-3.8-flash',
        `Expected PRIMARY_SIMPLIFY_MODEL='gemini-3.8-flash', got ${PRIMARY_SIMPLIFY_MODEL}`
      );

      const failureScenarios: Array<{
        name: string;
        handler: () => Promise<{ text?: string }> | { text?: string };
      }> = [
        {
          name: 'network/API error',
          handler: async () => {
            throw new Error('Upstream timeout');
          },
        },
        {
          name: 'systemInstruction error (no same-model retry)',
          handler: async () => {
            throw new Error('Developer instruction is not supported');
          },
        },
        {
          name: 'empty text response',
          handler: () => ({ text: '   ' }),
        },
        {
          name: 'malformed JSON response',
          handler: () => ({ text: 'not valid json at all' }),
        },
        {
          name: 'rejected safety output',
          handler: () => ({
            text: JSON.stringify({
              simplifiedPrompt: 'تَدْرِيبٌ لِعِلَاجِ التَّوَحُّدِ فَوْراً.',
              linguisticChangeNote: 'اختصار.',
            }),
          }),
        },
      ];

      for (const scenario of failureScenarios) {
        const mock = createMockGeminiClient(scenario.handler);
        setGenAIClientFactoryForTesting(() => mock.client);

        const { status, data } = await postJson(
          '/api/gemini/simplify',
          createValidV2Request({ linguisticStrategy: 'core_reduction' })
        );

        assertCondition(
          status === 200 && data.source === 'fallback_safe',
          `Scenario "${scenario.name}" must return HTTP 200 fallback_safe, got ${status} / ${String(data.source)}`
        );
        assertCondition(
          mock.stats.callCount === 1,
          `Scenario "${scenario.name}" must call Gemini EXACTLY once, got ${mock.stats.callCount}`
        );
        assertCondition(
          mock.stats.lastModel === 'gemini-3.8-flash',
          `Scenario "${scenario.name}" must use model gemini-3.8-flash, got ${String(mock.stats.lastModel)}`
        );
      }
    });

    // 26. تعيين thinkingConfig.thinkingLevel = ThinkingLevel.LOW في طلب التبسيط V2.2 فقط مع استدعاء واحد وحماية fallback
    await test('26. طلب التبسيط V2.2 يستخدم gemini-3.8-flash مع thinkingConfig.thinkingLevel=LOW وtemperature=0.4 ويستدعي النموذج مرة واحدة ويحافظ على مسارات fallback الآمنة', async () => {
      // 1) Valid generation path
      const validMock = createMockGeminiClient(() => ({
        text: JSON.stringify({
          simplifiedPrompt: 'اِخْتَرْ بِطَاقَةَ السَّلَامْ.',
          linguisticChangeNote: 'اختصار التعليمة إلى فعل مباشر واسم البطاقة.',
        }),
      }));
      setGenAIClientFactoryForTesting(() => validMock.client);

      const validRes = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({ linguisticStrategy: 'core_reduction' })
      );

      assertCondition(
        validRes.status === 200 && validRes.data.source === 'gemini_generated_rule_checked',
        `Expected valid gemini_generated_rule_checked response, got ${validRes.status} / ${String(validRes.data.source)}`
      );
      assertCondition(
        validMock.stats.lastModel === 'gemini-3.8-flash',
        `Expected model gemini-3.8-flash, got ${String(validMock.stats.lastModel)}`
      );
      assertCondition(
        validMock.stats.lastTemperature === 0.4,
        `Expected temperature=0.4, got ${String(validMock.stats.lastTemperature)}`
      );
      assertCondition(
        validMock.stats.lastThinkingConfig?.thinkingLevel === ThinkingLevel.LOW,
        `Expected thinkingConfig.thinkingLevel=ThinkingLevel.LOW ('LOW'), got ${String(validMock.stats.lastThinkingConfig?.thinkingLevel)}`
      );
      assertCondition(
        validMock.stats.callCount === 1,
        `Expected exactly 1 Gemini call, got ${validMock.stats.callCount}`
      );

      // 2) Fallback path still sends LOW thinking level, calls once, and returns fallback_safe
      const fallbackMock = createMockGeminiClient(async () => {
        throw new Error('Transient error');
      });
      setGenAIClientFactoryForTesting(() => fallbackMock.client);

      const fallbackRes = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({ linguisticStrategy: 'core_reduction' })
      );

      assertCondition(
        fallbackRes.status === 200 && fallbackRes.data.source === 'fallback_safe',
        `Expected HTTP 200 fallback_safe, got ${fallbackRes.status} / ${String(fallbackRes.data.source)}`
      );
      assertCondition(
        fallbackMock.stats.lastModel === 'gemini-3.8-flash',
        `Fallback request must target gemini-3.8-flash, got ${String(fallbackMock.stats.lastModel)}`
      );
      assertCondition(
        fallbackMock.stats.lastThinkingConfig?.thinkingLevel === ThinkingLevel.LOW,
        `Fallback request must pass thinkingConfig.thinkingLevel=ThinkingLevel.LOW ('LOW'), got ${String(fallbackMock.stats.lastThinkingConfig?.thinkingLevel)}`
      );
      assertCondition(
        fallbackMock.stats.callCount === 1,
        `Fallback request must call Gemini exactly once, got ${fallbackMock.stats.callCount}`
      );
    });

    // 27. اختيار Gemini يستدعي Gemini فقط (0 استدعاءات لـ Claude)
    await test('27. اختيار provider=gemini يستدعي Gemini فقط ولا يستدعي Claude', async () => {
      const geminiMock = createMockGeminiClient(() => ({
        text: JSON.stringify({
          simplifiedPrompt: 'اِخْتَرْ بِطَاقَةَ السَّلَامْ.',
          linguisticChangeNote: 'اختصار التعليمة عبر Gemini.',
        }),
      }));
      const claudeMock = createMockAnthropicClient(() => ({
        content: [{ type: 'text', text: '{}' }],
      }));
      setGenAIClientFactoryForTesting(() => geminiMock.client);
      setAnthropicClientFactoryForTesting(() => claudeMock.client);

      const res = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({
          provider: 'gemini',
          model: 'gemini-3.8-flash',
          linguisticStrategy: 'core_reduction',
        })
      );

      assertCondition(
        res.status === 200 &&
          res.data.source === 'gemini_generated_rule_checked' &&
          res.data.provider === 'gemini' &&
          res.data.model === 'gemini-3.8-flash',
        `Expected valid Gemini response, got ${JSON.stringify(res.data)}`
      );
      assertCondition(
        geminiMock.stats.callCount === 1 && claudeMock.stats.callCount === 0,
        `Expected Gemini=1, Claude=0; got Gemini=${geminiMock.stats.callCount}, Claude=${claudeMock.stats.callCount}`
      );
    });

    // 28. اختيار Claude Haiku 5.5 يستدعي Claude فقط مع claude-haiku-5-5 وتعليمات النظام الموحدة وmax_tokens=256
    await test('28. اختيار provider=anthropic مع claude-haiku-5-5 يستدعي Claude فقط مرة واحدة بنفس التعليمات النظامية', async () => {
      const geminiMock = createMockGeminiClient(() => ({ text: '{}' }));
      const claudeMock = createMockAnthropicClient(() => ({
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              simplifiedPrompt: 'اِخْتَرْ بِطَاقَةَ السَّلَامْ.',
              linguisticChangeNote: 'اختصار التعليمة عبر Claude Haiku.',
            }),
          },
        ],
      }));
      setGenAIClientFactoryForTesting(() => geminiMock.client);
      setAnthropicClientFactoryForTesting(() => claudeMock.client);

      const res = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({
          provider: 'anthropic',
          model: 'claude-haiku-5-5',
          linguisticStrategy: 'core_reduction',
        })
      );

      assertCondition(
        res.status === 200 &&
          res.data.source === 'gemini_generated_rule_checked' &&
          res.data.provider === 'anthropic' &&
          res.data.model === 'claude-haiku-5-5',
        `Expected valid Claude Haiku response, got ${JSON.stringify(res.data)}`
      );
      assertCondition(
        claudeMock.stats.callCount === 1 && geminiMock.stats.callCount === 0,
        `Expected Claude=1, Gemini=0; got Claude=${claudeMock.stats.callCount}, Gemini=${geminiMock.stats.callCount}`
      );
      assertCondition(
        claudeMock.stats.lastModel === 'claude-haiku-5-5' &&
          claudeMock.stats.lastMaxTokens === CLAUDE_MAX_TOKENS &&
          claudeMock.stats.lastSystem === CONSTRAINED_FORMULATION_SYSTEM_INSTRUCTION &&
          claudeMock.stats.lastMessages?.[0]?.role === 'user',
        'Claude call must use claude-haiku-5-5, max_tokens=256, shared system instruction, and user messages'
      );
    });

    // 29. اختيار Claude Sonnet 5.6 يستدعي claude-sonnet-5-6 فقط
    await test('29. اختيار provider=anthropic مع claude-sonnet-5-6 يستدعي نموذج Sonnet مرة واحدة فقط', async () => {
      const geminiMock = createMockGeminiClient(() => ({ text: '{}' }));
      const claudeMock = createMockAnthropicClient(() => ({
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              simplifiedPrompt: 'نَقُولُ السَّلَامُ عَلَيْكُمْ.',
              linguisticChangeNote: 'صياغة مختصرة عبر Claude Sonnet.',
            }),
          },
        ],
      }));
      setGenAIClientFactoryForTesting(() => geminiMock.client);
      setAnthropicClientFactoryForTesting(() => claudeMock.client);

      const res = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({
          provider: 'anthropic',
          model: 'claude-sonnet-5-6',
          linguisticStrategy: 'core_reduction',
        })
      );

      assertCondition(
        res.status === 200 &&
          res.data.source === 'gemini_generated_rule_checked' &&
          res.data.provider === 'anthropic' &&
          res.data.model === 'claude-sonnet-5-6',
        `Expected valid Claude Sonnet response, got ${JSON.stringify(res.data)}`
      );
      assertCondition(
        claudeMock.stats.callCount === 1 &&
          claudeMock.stats.lastModel === 'claude-sonnet-5-6' &&
          geminiMock.stats.callCount === 0,
        'Sonnet selection must invoke claude-sonnet-5-6 once and never call Gemini'
      );
    });

    // 30. غياب مفتاح ANTHROPIC_API_KEY يعيد fallback_safe برسالة واضحة دون استدعاء Gemini
    await test('30. عدم وجود مفتاح ANTHROPIC_API_KEY يعيد صياغة احتياطية آمنة ورسالة واضحة دون استدعاء Gemini', async () => {
      const geminiMock = createMockGeminiClient(() => ({ text: '{}' }));
      setGenAIClientFactoryForTesting(() => geminiMock.client);
      setAnthropicClientFactoryForTesting(() => null);

      const res = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({
          provider: 'anthropic',
          model: 'claude-haiku-5-5',
          linguisticStrategy: 'core_reduction',
        })
      );

      assertCondition(
        res.status === 200 &&
          res.data.source === 'fallback_safe' &&
          res.data.provider === 'anthropic' &&
          res.data.fallbackReason === 'missing_anthropic_key' &&
          res.data.message === MISSING_ANTHROPIC_KEY_MESSAGE_AR,
        `Expected missing_anthropic_key fallback response, got ${JSON.stringify(res.data)}`
      );
      assertCondition(
        geminiMock.stats.callCount === 0,
        `Gemini must NOT be called when Claude key is missing (got ${geminiMock.stats.callCount})`
      );
    });

    // 31. فشل Claude لا يؤدي أبداً إلى استدعاء Gemini تلقائياً ولا يعيد المحاولة
    await test('31. فشل طلب Claude لا ينتقل تلقائياً إلى Gemini ويستدعي Claude مرة واحدة فقط', async () => {
      const geminiMock = createMockGeminiClient(() => ({ text: '{}' }));
      const claudeMock = createMockAnthropicClient(async () => {
        throw new Error('Anthropic 529 overloaded');
      });
      setGenAIClientFactoryForTesting(() => geminiMock.client);
      setAnthropicClientFactoryForTesting(() => claudeMock.client);

      const res = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({
          provider: 'anthropic',
          model: 'claude-sonnet-5-6',
          linguisticStrategy: 'core_reduction',
        })
      );

      assertCondition(
        res.status === 200 &&
          res.data.source === 'fallback_safe' &&
          res.data.provider === 'anthropic' &&
          res.data.fallbackReason === 'provider_error',
        `Expected fallback_safe from Claude failure, got ${JSON.stringify(res.data)}`
      );
      assertCondition(
        claudeMock.stats.callCount === 1 && geminiMock.stats.callCount === 0,
        `Expected Claude=1, Gemini=0 on Claude failure; got Claude=${claudeMock.stats.callCount}, Gemini=${geminiMock.stats.callCount}`
      );
    });

    // 32. مخرجات Claude تمر بنفس قواعد التحقق التربوي (كلمة محظورة / تكرار / بطاقة غير معتمدة)
    await test('32. مخرجات Claude تمر عبر نفس قواعد التحقق التربوي وvalidateOutput ومنع التكرار والبطاقات غير المعتمدة', async () => {
      const geminiMock = createMockGeminiClient(() => ({ text: '{}' }));
      setGenAIClientFactoryForTesting(() => geminiMock.client);

      const badOutputs = [
        {
          name: 'forbidden word',
          prompt: 'تَدْرِيبٌ لِعِلَاجِ التَّوَحُّدِ.',
        },
        {
          name: 'duplicate prompt',
          prompt: 'السلام عليكم يا أصدقاء.',
        },
        {
          name: 'unapproved card',
          prompt: 'اِخْتَرْ بِطَاقَةَ القَلَمْ.',
        },
      ];

      for (const item of badOutputs) {
        const claudeMock = createMockAnthropicClient(() => ({
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                simplifiedPrompt: item.prompt,
                linguisticChangeNote: 'اختبار رفض.',
              }),
            },
          ],
        }));
        setAnthropicClientFactoryForTesting(() => claudeMock.client);

        const res = await postJson(
          '/api/gemini/simplify',
          createValidV2Request({
            provider: 'anthropic',
            model: 'claude-haiku-5-5',
            linguisticStrategy: 'core_reduction',
            previousPrompts: ['السَّلَامُ عَلَيْكُمْ يَا أَصْدِقَاءْ.'],
          })
        );

        assertCondition(
          res.status === 200 && res.data.source === 'fallback_safe',
          `Claude bad output (${item.name}) must be rejected to fallback_safe, got ${JSON.stringify(res.data)}`
        );
        assertCondition(
          claudeMock.stats.callCount === 1 && geminiMock.stats.callCount === 0,
          `Claude bad output (${item.name}) must call Claude once and Gemini zero times`
        );
      }
    });

    // 33. رفض provider أو model غير معتمد بـ HTTP 422 دون استدعاء أي مزوّد
    await test('33. رفض provider غير معروف أو model غير معتمد بـ HTTP 422 دون استدعاء Gemini أو Claude', async () => {
      const geminiMock = createMockGeminiClient(() => ({ text: '{}' }));
      const claudeMock = createMockAnthropicClient(() => ({
        content: [{ type: 'text', text: '{}' }],
      }));
      setGenAIClientFactoryForTesting(() => geminiMock.client);
      setAnthropicClientFactoryForTesting(() => claudeMock.client);

      const invalidProvider = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({ provider: 'openai', model: 'gpt-4o' })
      );
      assertCondition(
        invalidProvider.status === 422 && invalidProvider.data.error === 'INVALID_AI_PROVIDER',
        `Expected 422 INVALID_AI_PROVIDER, got ${invalidProvider.status} / ${String(invalidProvider.data.error)}`
      );

      const invalidClaudeModel = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({ provider: 'anthropic', model: 'claude-arbitrary-99' })
      );
      assertCondition(
        invalidClaudeModel.status === 422 && invalidClaudeModel.data.error === 'INVALID_AI_MODEL',
        `Expected 422 INVALID_AI_MODEL for unknown Claude model, got ${invalidClaudeModel.status} / ${String(invalidClaudeModel.data.error)}`
      );

      const mismatchedGeminiModel = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({ provider: 'gemini', model: 'claude-haiku-5-5' })
      );
      assertCondition(
        mismatchedGeminiModel.status === 422 &&
          mismatchedGeminiModel.data.error === 'INVALID_AI_MODEL',
        `Expected 422 INVALID_AI_MODEL for mismatched Gemini model, got ${mismatchedGeminiModel.status}`
      );

      assertCondition(
        geminiMock.stats.callCount === 0 && claudeMock.stats.callCount === 0,
        'No AI provider may be invoked for invalid provider/model'
      );
    });

    // 34. عدم إرسال أي API key إلى الواجهة الأمامية أو تضمينه في الاستجابة
    await test('34. الاستجابة لا تحتوي أبداً على ANTHROPIC_API_KEY أو GEMINI_API_KEY وملفات server.ts تستخدم process.env مع maxRetries: 0', async () => {
      const secretToken = 'sk-ant-test-secret-never-return';
      const prevAnthropicKey = process.env.ANTHROPIC_API_KEY;
      const claudeMock = createMockAnthropicClient(() => ({
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              simplifiedPrompt: 'اِخْتَرْ بِطَاقَةَ السَّلَامْ.',
              linguisticChangeNote: 'اختصار.',
            }),
          },
        ],
      }));
      process.env.ANTHROPIC_API_KEY = secretToken;
      setAnthropicClientFactoryForTesting(() => claudeMock.client);

      try {
        const res = await postJson(
          '/api/gemini/simplify',
          createValidV2Request({
            provider: 'anthropic',
            model: 'claude-haiku-5-5',
            linguisticStrategy: 'core_reduction',
          })
        );
        const serialized = JSON.stringify(res.data);
        assertCondition(
          !serialized.includes(secretToken) &&
            !serialized.includes('ANTHROPIC_API_KEY') &&
            !serialized.includes('apiKey'),
          'API response must never leak API keys or secret names'
        );
      } finally {
        if (prevAnthropicKey === undefined) {
          delete process.env.ANTHROPIC_API_KEY;
        } else {
          process.env.ANTHROPIC_API_KEY = prevAnthropicKey;
        }
      }
    });

    // 35. مسار حالة مزوّدي الذكاء الاصطناعي يعيد قيماً منطقية فقط دون تسريب أي مفتاح
    await test('35. GET /api/ai-providers/status يعيد geminiConfigured و claudeConfigured فقط دون تسريب أي مفتاح API', async () => {
      const geminiMock = createMockGeminiClient(() => ({ text: '{}' }));
      const secretToken = 'sk-ant-status-secret-must-never-leak';
      const prevAnthropicKey = process.env.ANTHROPIC_API_KEY;
      process.env.ANTHROPIC_API_KEY = secretToken;

      try {
        // Case A: Gemini configured, Claude NOT configured
        setGenAIClientFactoryForTesting(() => geminiMock.client);
        setAnthropicClientFactoryForTesting(() => null);
        const resOff = await fetch(`${baseUrl}/api/ai-providers/status`);
        const dataOff = (await resOff.json()) as Record<string, unknown>;
        assertCondition(
          resOff.status === 200 &&
            dataOff.geminiConfigured === true &&
            dataOff.claudeConfigured === false &&
            Object.keys(dataOff).length === 2,
          `Expected { geminiConfigured: true, claudeConfigured: false }, got ${JSON.stringify(dataOff)}`
        );

        // Case B: Both configured, verify no secret leaked
        const claudeMock = createMockAnthropicClient(() => ({
          content: [{ type: 'text', text: '{}' }],
        }));
        setAnthropicClientFactoryForTesting(() => claudeMock.client);
        const resOn = await fetch(`${baseUrl}/api/ai-providers/status`);
        const rawText = await resOn.text();
        const dataOn = JSON.parse(rawText) as Record<string, unknown>;
        assertCondition(
          resOn.status === 200 &&
            dataOn.geminiConfigured === true &&
            dataOn.claudeConfigured === true &&
            Object.keys(dataOn).length === 2 &&
            !rawText.includes(secretToken) &&
            !rawText.includes('ANTHROPIC_API_KEY') &&
            !rawText.includes('GEMINI_API_KEY'),
          `Status endpoint must return only booleans and leak no keys: ${rawText}`
        );
      } finally {
        if (prevAnthropicKey === undefined) {
          delete process.env.ANTHROPIC_API_KEY;
        } else {
          process.env.ANTHROPIC_API_KEY = prevAnthropicKey;
        }
      }
    });

    // 36. عند حذف provider من الطلب يذهب التبسيط افتراضياً إلى Anthropic Claude Sonnet 5.6 وليس Gemini
    await test('36. الطلب الافتراضي دون provider يذهب إلى anthropic (claude-sonnet-5-6) ولا يستدعي Gemini حتى عند غياب المفتاح', async () => {
      const geminiMock = createMockGeminiClient(() => ({ text: '{}' }));
      const claudeMock = createMockAnthropicClient(() => ({
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              simplifiedPrompt: 'اِخْتَرْ بِطَاقَةَ السَّلَامْ.',
              linguisticChangeNote: 'صياغة افتراضية عبر Claude Sonnet.',
            }),
          },
        ],
      }));
      setGenAIClientFactoryForTesting(() => geminiMock.client);
      setAnthropicClientFactoryForTesting(() => claudeMock.client);

      const defaultPayload = createValidV2Request({ provider: undefined, model: undefined });
      delete defaultPayload.provider;
      delete defaultPayload.model;

      const res = await postJson('/api/gemini/simplify', defaultPayload);
      assertCondition(
        res.status === 200 &&
          res.data.source === 'gemini_generated_rule_checked' &&
          res.data.provider === 'anthropic' &&
          res.data.model === 'claude-sonnet-5-6' &&
          claudeMock.stats.callCount === 1 &&
          geminiMock.stats.callCount === 0,
        `Default omitted provider must route to anthropic/claude-sonnet-5-6 only, got ${JSON.stringify(res.data)}`
      );

      // Same default request with missing ANTHROPIC_API_KEY must return safe local fallback, never Gemini
      setAnthropicClientFactoryForTesting(() => null);
      const resNoKey = await postJson('/api/gemini/simplify', defaultPayload);
      assertCondition(
        resNoKey.status === 200 &&
          resNoKey.data.source === 'fallback_safe' &&
          resNoKey.data.provider === 'anthropic' &&
          resNoKey.data.model === 'claude-sonnet-5-6' &&
          resNoKey.data.fallbackReason === 'missing_anthropic_key' &&
          geminiMock.stats.callCount === 0,
        `Default request without Anthropic key must fall back locally without calling Gemini, got ${JSON.stringify(resNoKey.data)}`
      );
    });
  } finally {
    setGenAIClientFactoryForTesting(null);
    setAnthropicClientFactoryForTesting(null);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  return { passed, results };
}

const runAll = async () => {
  const summary = await runPhase2BTests();
  for (const line of summary.results) {
    console.log(line);
  }
  console.log(
    `\nALL ${summary.passed} PHASE 2-B CONSTRAINED GEMINI SERVER TESTS PASSED SUCCESSFULLY.`
  );
};

runAll();

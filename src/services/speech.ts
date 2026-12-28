export const DEFAULT_ELEVENLABS_KEY = 'sk_4b016843f0b1ebd14f286187aa25023d6248edc8c4efeea9';
export const DEFAULT_VOICE_ID = 'EXAVITQu4vr4xnSDxMaL';
export const DEFAULT_PLAYBACK_RATE = 0.88;
const ELEVENLABS_TIMEOUT_MS = 12000;

export const ASMAE_VOICE_OPTIONS = [
  {
    id: 'EXAVITQu4vr4xnSDxMaL',
    name: 'Sarah — معلمة هادئة وحنونة (الافتراضي)',
    description: 'نبرة لطيفة ومتأنية مناسبة جداً لأطفال طيف التوحد',
  },
  {
    id: '21m00Tcm4TlvDq8ikWAM',
    name: 'Rachel — نبرة دافئة وواضحة',
    description: 'صوت بديل (قد يتطلب باقة مدفوعة؛ يعود تلقائياً إلى Sarah عند عدم التوفر)',
  },
];

export const audioCache = new Map<string, string>();
const audioBufferCache = new Map<string, ArrayBuffer>();

let sharedAudio: HTMLAudioElement | null = null;
let sharedAudioContext: AudioContext | null = null;
let currentBufferSource: AudioBufferSourceNode | null = null;
let currentAbortController: AbortController | null = null;
let activePlaybackId = 0;

function getAudioContextConstructor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  const win = window as Window & {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  return win.AudioContext || win.webkitAudioContext || null;
}

/**
 * Unlocks Web Audio & reusable HTMLAudioElement synchronously inside a user gesture
 * so audio can still play reliably after an async ElevenLabs fetch inside iframes.
 */
function unlockAudioPlayback(): void {
  if (typeof window === 'undefined') return;

  if (!sharedAudio) {
    try {
      const el = new Audio();
      el.preload = 'auto';
      el.setAttribute('playsinline', 'true');
      sharedAudio = el;
    } catch {
      sharedAudio = null;
    }
  }

  const AudioCtx = getAudioContextConstructor();
  if (!AudioCtx) return;

  try {
    if (!sharedAudioContext || sharedAudioContext.state === 'closed') {
      sharedAudioContext = new AudioCtx();
    }
    if (sharedAudioContext.state === 'suspended') {
      void sharedAudioContext.resume().catch(() => {
        // Ignore; browser may still allow HTMLAudioElement playback
      });
    }
    // Play a 1-sample silent buffer once to unlock iOS/Safari/Chrome iframe Web Audio
    const silentBuffer = sharedAudioContext.createBuffer(1, 1, 22050);
    const silentSource = sharedAudioContext.createBufferSource();
    silentSource.buffer = silentBuffer;
    silentSource.connect(sharedAudioContext.destination);
    silentSource.start(0);
  } catch {
    // Ignore unlock failures
  }
}

/**
 * Adds gentle breathing pauses (...) between key Arabic words/clauses
 * before sending to ElevenLabs so auditory processing is calm and deliberate for ASD learners.
 */
export function formatTextWithCalmPauses(rawText: string): string {
  const cleaned = rawText.trim().replace(/\s+/g, ' ');
  if (!cleaned) return '';

  // Replace commas with a deliberate pause
  const withCommaPauses = cleaned.replace(/،/g, ' ... ');
  const words = withCommaPauses.split(/\s+/).filter(Boolean);

  // If short phrase (2-4 words), insert a gentle pause "..." between key words
  if (words.length <= 4) {
    return words.join(' ... ');
  }

  // For longer sentences, insert a gentle breathing pause every 2 words if not already paused
  const result: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    result.push(word);
    const isLast = i === words.length - 1;
    const nextIsPause = words[i + 1] === '...';
    const currentIsPause = word === '...' || word.endsWith('.') || word.endsWith('؟') || word.endsWith('!');
    if (!isLast && !currentIsPause && !nextIsPause && i % 2 === 1) {
      result.push('...');
    }
  }
  return result.join(' ').replace(/\s+\.\.\.\s+\.\.\./g, ' ... ');
}

export function getSavedPlaybackRate(): number {
  if (typeof window === 'undefined') return DEFAULT_PLAYBACK_RATE;
  const saved = parseFloat(localStorage.getItem('ASMAE_PLAYBACK_RATE') || '');
  if (!Number.isNaN(saved) && saved >= 0.7 && saved <= 1.0) {
    return Number(saved.toFixed(2));
  }
  return DEFAULT_PLAYBACK_RATE;
}

export function setSavedPlaybackRate(rate: number): number {
  const clamped = Math.min(1.0, Math.max(0.7, Number(rate.toFixed(2))));
  if (typeof window !== 'undefined') {
    localStorage.setItem('ASMAE_PLAYBACK_RATE', String(clamped));
  }
  if (sharedAudio) {
    try {
      sharedAudio.playbackRate = clamped;
    } catch {
      // ignore
    }
  }
  if (currentBufferSource) {
    try {
      currentBufferSource.playbackRate.value = clamped;
    } catch {
      // ignore
    }
  }
  return clamped;
}

function stopCurrentPlaybackOnly(): boolean {
  if (currentAbortController) {
    try {
      currentAbortController.abort();
    } catch {
      // ignore
    }
    currentAbortController = null;
  }

  if (sharedAudio) {
    try {
      sharedAudio.onended = null;
      sharedAudio.onerror = null;
      sharedAudio.pause();
      sharedAudio.currentTime = 0;
    } catch {
      // ignore
    }
  }

  if (currentBufferSource) {
    try {
      currentBufferSource.onended = null;
      currentBufferSource.stop();
      currentBufferSource.disconnect();
    } catch {
      // ignore
    }
    currentBufferSource = null;
  }

  let canceledSpeechSynthesis = false;
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
        window.speechSynthesis.cancel();
        canceledSpeechSynthesis = true;
      }
    } catch {
      // ignore
    }
  }
  return canceledSpeechSynthesis;
}

export function stopAllAudio(): void {
  activePlaybackId += 1;
  stopCurrentPlaybackOnly();
}

function applyAudioPlaybackSettings(audio: HTMLAudioElement, rate: number): void {
  audio.playbackRate = rate;
  // Preserve natural pitch when slowing down audio for ASD sensory comfort
  if ('preservesPitch' in audio) {
    (audio as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = true;
  }
}

function isAutoplayBlockedError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as { name?: string; message?: string };
  return (
    err.name === 'NotAllowedError' ||
    (typeof err.message === 'string' && /notallowed|interact with the document/i.test(err.message))
  );
}

async function playWithHtmlAudio(
  audioUrl: string,
  playbackRate: number,
  playbackId: number,
  onStartSpeaking?: () => void,
  onEndSpeaking?: () => void
): Promise<boolean> {
  if (typeof Audio === 'undefined') return false;
  if (playbackId !== activePlaybackId) return true;

  if (!sharedAudio) {
    sharedAudio = new Audio();
    sharedAudio.preload = 'auto';
    sharedAudio.setAttribute('playsinline', 'true');
  }

  const audio = sharedAudio;
  audio.onended = null;
  audio.onerror = null;
  audio.src = audioUrl;
  applyAudioPlaybackSettings(audio, playbackRate);

  await new Promise<void>((resolve, reject) => {
    let settled = false;

    const handleEnded = () => {
      if (playbackId === activePlaybackId && onEndSpeaking) {
        onEndSpeaking();
      }
    };

    const handleError = () => {
      if (!settled) {
        settled = true;
        reject(new Error('HTMLAudioElement playback error'));
      } else if (playbackId === activePlaybackId && onEndSpeaking) {
        onEndSpeaking();
      }
    };

    audio.onended = handleEnded;
    audio.onerror = handleError;

    const playPromise = audio.play();
    if (playPromise && typeof playPromise.then === 'function') {
      playPromise
        .then(() => {
          settled = true;
          if (playbackId === activePlaybackId && onStartSpeaking) {
            onStartSpeaking();
          }
          resolve();
        })
        .catch((err) => {
          if (!settled) {
            settled = true;
            audio.onended = null;
            audio.onerror = null;
            reject(err);
          }
        });
    } else {
      settled = true;
      if (playbackId === activePlaybackId && onStartSpeaking) {
        onStartSpeaking();
      }
      resolve();
    }
  });

  return true;
}

async function playWithWebAudio(
  audioBufferData: ArrayBuffer,
  playbackRate: number,
  playbackId: number,
  onStartSpeaking?: () => void,
  onEndSpeaking?: () => void
): Promise<boolean> {
  const AudioCtx = getAudioContextConstructor();
  if (!AudioCtx) return false;
  if (playbackId !== activePlaybackId) return true;

  if (!sharedAudioContext || sharedAudioContext.state === 'closed') {
    sharedAudioContext = new AudioCtx();
  }
  const ctx = sharedAudioContext;
  if (ctx.state === 'suspended') {
    await ctx.resume();
  }

  // Copy buffer because decodeAudioData may detach the passed ArrayBuffer
  const decoded = await ctx.decodeAudioData(audioBufferData.slice(0));
  if (playbackId !== activePlaybackId) return true;

  const source = ctx.createBufferSource();
  source.buffer = decoded;
  source.playbackRate.value = playbackRate;
  source.connect(ctx.destination);
  currentBufferSource = source;

  source.onended = () => {
    if (currentBufferSource === source) {
      currentBufferSource = null;
    }
    if (playbackId === activePlaybackId && onEndSpeaking) {
      onEndSpeaking();
    }
  };

  if (onStartSpeaking) onStartSpeaking();
  source.start(0);
  return true;
}

async function fetchElevenLabsAudio(params: {
  voiceId: string;
  apiKey: string;
  pacedText: string;
  signal: AbortSignal;
}): Promise<{ status: number; buffer?: ArrayBuffer; errorText?: string }> {
  const response = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${params.voiceId}`, {
    method: 'POST',
    headers: {
      Accept: 'audio/mpeg',
      'Content-Type': 'application/json',
      'xi-api-key': params.apiKey,
    },
    body: JSON.stringify({
      text: params.pacedText,
      model_id: 'eleven_multilingual_v2',
      voice_settings: {
        stability: 0.90,
        similarity_boost: 0.80,
        style: 0.0,
        speed: 0.78,
        use_speaker_boost: true,
      },
    }),
    signal: params.signal,
  });

  if (!response.ok) {
    let errorText = '';
    try {
      errorText = await response.text();
    } catch {
      // ignore
    }
    return { status: response.status, errorText };
  }

  const buffer = await response.arrayBuffer();
  return { status: response.status, buffer };
}

function selectArabicVoice(): SpeechSynthesisVoice | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
  try {
    const voices = window.speechSynthesis.getVoices();
    if (!voices || voices.length === 0) return null;
    return (
      voices.find((v) => v.lang.toLowerCase() === 'ar-sa') ||
      voices.find((v) => v.lang.toLowerCase().startsWith('ar')) ||
      null
    );
  } catch {
    return null;
  }
}

export async function speakArabicText(
  text: string,
  soundEnabled: boolean = true,
  onStartSpeaking?: () => void,
  onEndSpeaking?: () => void,
  onError?: (message: string) => void
): Promise<void> {
  if (!soundEnabled || !text || !text.trim()) {
    if (onEndSpeaking) onEndSpeaking();
    return;
  }

  const playbackId = ++activePlaybackId;
  const canceledSpeechSynthesis = stopCurrentPlaybackOnly();
  unlockAudioPlayback();

  const cleanText = text.trim();
  const pacedTextForTTS = formatTextWithCalmPauses(cleanText);
  const playbackRate = getSavedPlaybackRate();

  const storedKey =
    (typeof window !== 'undefined' && localStorage.getItem('ELEVENLABS_API_KEY')) || '';
  const apiKey = (storedKey || DEFAULT_ELEVENLABS_KEY).trim();
  const requestedVoiceId =
    (typeof window !== 'undefined' && localStorage.getItem('ELEVENLABS_VOICE_ID')) ||
    DEFAULT_VOICE_ID;

  // 1. تشغيل فوري من الكاش (يدعم HTMLAudioElement وWeb Audio الاحتياطي داخل iframe)
  const preferredCacheKey = `${requestedVoiceId}_${pacedTextForTTS}`;
  const defaultCacheKey = `${DEFAULT_VOICE_ID}_${pacedTextForTTS}`;
  const cacheKeyToUse = audioCache.has(preferredCacheKey)
    ? preferredCacheKey
    : audioCache.has(defaultCacheKey)
    ? defaultCacheKey
    : null;

  let autoplayBlocked = false;

  if (cacheKeyToUse) {
    const cachedUrl = audioCache.get(cacheKeyToUse)!;
    const cachedBuffer = audioBufferCache.get(cacheKeyToUse);
    try {
      const played = await playWithHtmlAudio(
        cachedUrl,
        playbackRate,
        playbackId,
        onStartSpeaking,
        onEndSpeaking
      );
      if (played) return;
    } catch (htmlErr) {
      if (isAutoplayBlockedError(htmlErr)) {
        autoplayBlocked = true;
      }
      if (cachedBuffer) {
        try {
          const played = await playWithWebAudio(
            cachedBuffer,
            playbackRate,
            playbackId,
            onStartSpeaking,
            onEndSpeaking
          );
          if (played) return;
        } catch (webAudioErr) {
          if (isAutoplayBlockedError(webAudioErr)) {
            autoplayBlocked = true;
          }
        }
      }
      // If cached playback fails for non-autoplay reasons, continue to re-fetch
    }
  }

  // 2. جلب الصوت من ElevenLabs مع مهلة زمنية وتراجع تلقائي عند عدم توفر الصوت أو المفتاح المحفوظ محلياً
  const controller = new AbortController();
  currentAbortController = controller;
  const timeoutId = setTimeout(() => controller.abort(), ELEVENLABS_TIMEOUT_MS);

  try {
    let resolvedVoiceId = requestedVoiceId;
    let resolvedApiKey = apiKey;

    let result = await fetchElevenLabsAudio({
      voiceId: resolvedVoiceId,
      apiKey: resolvedApiKey,
      pacedText: pacedTextForTTS,
      signal: controller.signal,
    });

    // Fallback to DEFAULT_ELEVENLABS_KEY if a stale custom localStorage key failed with 401
    if (
      !result.buffer &&
      result.status === 401 &&
      resolvedApiKey !== DEFAULT_ELEVENLABS_KEY
    ) {
      console.warn('Stored ELEVENLABS_API_KEY returned 401; retrying with default key.');
      resolvedApiKey = DEFAULT_ELEVENLABS_KEY;
      result = await fetchElevenLabsAudio({
        voiceId: resolvedVoiceId,
        apiKey: resolvedApiKey,
        pacedText: pacedTextForTTS,
        signal: controller.signal,
      });
    }

    // Fallback to DEFAULT_VOICE_ID (Sarah) if selected voice is unavailable/paid-only (400/402/404)
    if (
      !result.buffer &&
      (result.status === 400 || result.status === 402 || result.status === 404) &&
      resolvedVoiceId !== DEFAULT_VOICE_ID
    ) {
      console.warn(
        `Voice "${resolvedVoiceId}" returned HTTP ${result.status}; falling back to default voice Sarah.`
      );
      resolvedVoiceId = DEFAULT_VOICE_ID;
      result = await fetchElevenLabsAudio({
        voiceId: resolvedVoiceId,
        apiKey: resolvedApiKey,
        pacedText: pacedTextForTTS,
        signal: controller.signal,
      });
    }

    if (playbackId !== activePlaybackId) {
      return;
    }

    if (!result.buffer || result.buffer.byteLength === 0) {
      throw new Error(
        `ElevenLabs HTTP Error: ${result.status}${result.errorText ? ` — ${result.errorText.slice(0, 180)}` : ''}`
      );
    }

    const blob = new Blob([result.buffer], { type: 'audio/mpeg' });
    const audioUrl = URL.createObjectURL(blob);
    const cacheKey = `${resolvedVoiceId}_${pacedTextForTTS}`;
    audioCache.set(cacheKey, audioUrl);
    audioBufferCache.set(cacheKey, result.buffer);

    try {
      const played = await playWithHtmlAudio(
        audioUrl,
        playbackRate,
        playbackId,
        onStartSpeaking,
        onEndSpeaking
      );
      if (played) return;
    } catch (htmlErr) {
      if (isAutoplayBlockedError(htmlErr)) {
        autoplayBlocked = true;
      }
      console.warn('HTMLAudioElement play failed, trying Web Audio fallback:', htmlErr);
      try {
        const played = await playWithWebAudio(
          result.buffer,
          playbackRate,
          playbackId,
          onStartSpeaking,
          onEndSpeaking
        );
        if (played) return;
      } catch (webAudioErr) {
        if (isAutoplayBlockedError(webAudioErr)) {
          autoplayBlocked = true;
        }
        console.warn('Web Audio fallback failed:', webAudioErr);
      }
    }
  } catch (error) {
    if (playbackId !== activePlaybackId) {
      return;
    }
    console.warn('ElevenLabs TTS fallback triggered:', error);
  } finally {
    clearTimeout(timeoutId);
    if (currentAbortController === controller) {
      currentAbortController = null;
    }
  }

  if (playbackId !== activePlaybackId) {
    return;
  }

  // If browser blocked autoplay after user-gesture expiry, tell the user clearly instead of silent failure
  if (autoplayBlocked) {
    if (onError) {
      onError('تعذر تشغيل الصوت تلقائياً في المتصفح. انقري مرة أخرى على زر «تشغيل الصوت بصوت أسماء».');
    }
    if (onEndSpeaking) onEndSpeaking();
    return;
  }

  // 3. البديل التلقائي عبر Web Speech API مع اختيار صوت عربي وتجنب خطأ الإلغاء المتزامن في Chrome
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      if (window.speechSynthesis.paused) {
        window.speechSynthesis.resume();
      }
      const startUtterance = () => {
        if (playbackId !== activePlaybackId) return;
        const utterance = new SpeechSynthesisUtterance(cleanText);
        utterance.lang = 'ar-SA';
        const arabicVoice = selectArabicVoice();
        if (arabicVoice) {
          utterance.voice = arabicVoice;
        }
        utterance.rate = Math.min(0.85, playbackRate);
        let started = false;
        utterance.onstart = () => {
          started = true;
          if (playbackId === activePlaybackId && onStartSpeaking) {
            onStartSpeaking();
          }
        };
        utterance.onend = () => {
          if (playbackId === activePlaybackId && onEndSpeaking) {
            onEndSpeaking();
          }
        };
        utterance.onerror = (evt) => {
          if (playbackId !== activePlaybackId) return;
          if (!started && onError && evt.error !== 'canceled' && evt.error !== 'interrupted') {
            onError('تعذر تشغيل الصوت عبر المتصفح. يرجى التحقق من اتصال الإنترنت وإعدادات الصوت.');
          }
          if (onEndSpeaking) onEndSpeaking();
        };
        // Transition out of loading state immediately so the button is never stuck
        if (onStartSpeaking) onStartSpeaking();
        window.speechSynthesis.speak(utterance);
      };

      if (canceledSpeechSynthesis) {
        setTimeout(startUtterance, 60);
      } else {
        startUtterance();
      }
      return;
    } catch {
      if (onError) {
        onError('تعذر تشغيل الصوت حالياً. يرجى التحقق من اتصال الإنترنت أو إعدادات صوت المتصفح.');
      }
      if (onEndSpeaking) onEndSpeaking();
    }
  } else {
    if (onError) {
      onError('تعذر تشغيل الصوت حالياً. هذا المتصفح لا يدعم النطق الصوتي الاحتياطي.');
    }
    if (onEndSpeaking) onEndSpeaking();
  }
}

class AsmaeSpeechService {
  private muted = false;
  private isSpeaking = false;
  private isLoading = false;
  private stateListeners: Array<(state: { isSpeaking: boolean; isLoading: boolean }) => void> = [];
  private speakingListeners: Array<(isSpeaking: boolean) => void> = [];
  private errorListeners: Array<(message: string) => void> = [];

  public get audioCache(): Map<string, string> {
    return audioCache;
  }

  public getPlaybackRate(): number {
    return getSavedPlaybackRate();
  }

  public setPlaybackRate(rate: number): number {
    return setSavedPlaybackRate(rate);
  }

  public isPromptCached(text: string): boolean {
    const voiceId =
      (typeof window !== 'undefined' && localStorage.getItem('ELEVENLABS_VOICE_ID')) ||
      DEFAULT_VOICE_ID;
    const pacedText = formatTextWithCalmPauses(text.trim());
    return (
      audioCache.has(`${voiceId}_${pacedText}`) ||
      audioCache.has(`${DEFAULT_VOICE_ID}_${pacedText}`)
    );
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public setMuted(mute: boolean): void {
    this.muted = mute;
    if (mute) {
      this.emergencyStop();
    }
  }

  public onSpeakingChange(cb: (isSpeaking: boolean) => void): () => void {
    this.speakingListeners.push(cb);
    cb(this.isSpeaking);
    return () => {
      this.speakingListeners = this.speakingListeners.filter((l) => l !== cb);
    };
  }

  public onAudioStateChange(
    cb: (state: { isSpeaking: boolean; isLoading: boolean }) => void
  ): () => void {
    this.stateListeners.push(cb);
    cb({ isSpeaking: this.isSpeaking, isLoading: this.isLoading });
    return () => {
      this.stateListeners = this.stateListeners.filter((l) => l !== cb);
    };
  }

  public onAudioError(cb: (message: string) => void): () => void {
    this.errorListeners.push(cb);
    return () => {
      this.errorListeners = this.errorListeners.filter((l) => l !== cb);
    };
  }

  private emitError(message: string) {
    for (const cb of this.errorListeners) {
      cb(message);
    }
  }

  private updateState(speaking: boolean, loading: boolean) {
    this.isSpeaking = speaking;
    this.isLoading = loading;
    for (const cb of this.speakingListeners) {
      cb(speaking);
    }
    for (const cb of this.stateListeners) {
      cb({ isSpeaking: speaking, isLoading: loading });
    }
  }

  public async speak(text: string, onComplete?: () => void): Promise<void> {
    if (this.muted || !text || !text.trim()) {
      this.updateState(false, false);
      if (onComplete) onComplete();
      return;
    }

    const isCached = this.isPromptCached(text);
    this.updateState(false, !isCached);

    await speakArabicText(
      text,
      !this.muted,
      () => {
        this.updateState(true, false);
      },
      () => {
        this.updateState(false, false);
        if (onComplete) onComplete();
      },
      (errorMessage) => {
        this.emitError(errorMessage);
      }
    );
  }

  public emergencyStop(): void {
    stopAllAudio();
    this.updateState(false, false);
  }
}

export const speechService = new AsmaeSpeechService();

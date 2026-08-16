import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle, ChevronDown, Loader2, RefreshCw, X } from 'lucide-react';
import { type AiProviderId } from '@/lib/llm/registry';
import { fetchOllamaModels } from '@/lib/llm/providers/ollama';
import { OLLAMA_DEFAULT_BASE_URL, OLLAMA_DEFAULT_MODEL, OLLAMA_SUGGESTED_MODELS } from '@/lib/llm/types';
import {
  buildOllamaModelOptions,
  CODEX_MODEL_OPTIONS,
  DEFAULT_ZAI_WEB_SEARCH_BACKEND,
  DEEPSEEK_MODEL_OPTIONS,
  GEMINI_CLI_MODEL_OPTIONS,
  GEMINI_REST_MODEL_OPTIONS,
  WEB_SEARCH_MODEL_OPTIONS,
  ZAI_MODEL_OPTIONS,
  type CodexNativeWebSearchContextSize,
  type CodexNativeWebSearchMode,
  type CodexReasoningEffort,
  type CodexTextVerbosity,
  type DeepSeekModelId,
  type GeminiRestModelId,
  type WebSearchModelId,
  type ZaiModelId,
  type ZaiWebSearchBackend,
} from './pageHelpers';
import {
  CLAUDE_CODE_MODEL_OPTIONS,
  type ClaudeCodeModelId,
} from '@/lib/claudeCodeModels';
import {
  GITHUB_COPILOT_MODEL_OPTIONS,
  getGitHubCopilotReasoningEffortOptions,
  normalizeGitHubCopilotReasoningEffort,
  type GitHubCopilotModelId,
  type GitHubCopilotReasoningEffort,
} from '@/lib/githubCopilotModels';
import { getCitationStyleOptions, type ApaPaperType, type CitationStyle } from '@/lib/citationStyle';

type BoolSetter = React.Dispatch<React.SetStateAction<boolean>>;
type StringSetter = React.Dispatch<React.SetStateAction<string>>;

type CodexAuthStatus = {
  authenticated: boolean;
  source?: string;
  accountIdPresent: boolean;
  refreshable: boolean;
  error?: string;
};

interface GitHubCopilotAuthState {
  status?: 'idle' | 'authorizing' | 'authorized' | 'expired' | 'denied' | 'error';
  userCode?: string;
  verificationUri?: string;
  message?: string;
}

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSave: () => void;
  apiKeySaved: boolean;
  aiProvider: AiProviderId;
  setAiProvider: React.Dispatch<React.SetStateAction<AiProviderId>>;
  citationStyle: CitationStyle;
  setCitationStyle: React.Dispatch<React.SetStateAction<CitationStyle>>;
  apaPaperType: ApaPaperType;
  setApaPaperType: React.Dispatch<React.SetStateAction<ApaPaperType>>;
  settingsSectionsOpen: Record<string, boolean>;
  toggleSettingsSection: (section: string) => void;
  githubCopilotTokenInput: string;
  setGithubCopilotTokenInput: StringSetter;
  githubCopilotSessionTone: string;
  hasGitHubCopilotSession: boolean;
  githubCopilotAuthState: GitHubCopilotAuthState | null;
  githubCopilotSessionLabel: string;
  githubCopilotSessionMessage: string;
  handleStartGitHubCopilotLogin: () => void | Promise<void>;
  githubCopilotModel: GitHubCopilotModelId;
  setGithubCopilotModel: React.Dispatch<React.SetStateAction<GitHubCopilotModelId>>;
  githubCopilotReasoningEffort: GitHubCopilotReasoningEffort;
  setGithubCopilotReasoningEffort: React.Dispatch<React.SetStateAction<GitHubCopilotReasoningEffort>>;
  claudeCodePath: string;
  setClaudeCodePath: StringSetter;
  claudeCodeModel: ClaudeCodeModelId;
  setClaudeCodeModel: React.Dispatch<React.SetStateAction<ClaudeCodeModelId>>;
  claudeEffortLevel: 'low' | 'normal' | 'high';
  setClaudeEffortLevel: React.Dispatch<React.SetStateAction<'low' | 'normal' | 'high'>>;
  cliUseApiForWebTools: boolean;
  setCliUseApiForWebTools: BoolSetter;
  cliFallbackToApiEnabled: boolean;
  setCliFallbackToApiEnabled: BoolSetter;
  zaiModel: ZaiModelId;
  setZaiModel: React.Dispatch<React.SetStateAction<ZaiModelId>>;
  zaiApiKeyInput: string;
  setZaiApiKeyInput: StringSetter;
  zaiWebSearchBackend: ZaiWebSearchBackend;
  setZaiWebSearchBackend: React.Dispatch<React.SetStateAction<ZaiWebSearchBackend>>;
  deepseekModel: DeepSeekModelId;
  setDeepseekModel: React.Dispatch<React.SetStateAction<DeepSeekModelId>>;
  deepseekApiKeyInput: string;
  setDeepseekApiKeyInput: StringSetter;
  ollamaBaseUrl: string;
  setOllamaBaseUrl: StringSetter;
  ollamaModelInput: string;
  setOllamaModelInput: StringSetter;
  codexModelInput: string;
  setCodexModelInput: StringSetter;
  codexReasoningEffort: CodexReasoningEffort;
  setCodexReasoningEffort: React.Dispatch<React.SetStateAction<CodexReasoningEffort>>;
  codexTextVerbosity: CodexTextVerbosity;
  setCodexTextVerbosity: React.Dispatch<React.SetStateAction<CodexTextVerbosity>>;
  codexTokenInput: string;
  setCodexTokenInput: StringSetter;
  codexManagedWebSearchEnabled: boolean;
  setCodexManagedWebSearchEnabled: BoolSetter;
  codexNativeWebSearchEnabled: boolean;
  setCodexNativeWebSearchEnabled: BoolSetter;
  codexNativeWebSearchMode: CodexNativeWebSearchMode;
  setCodexNativeWebSearchMode: React.Dispatch<React.SetStateAction<CodexNativeWebSearchMode>>;
  codexNativeWebSearchContextSize: CodexNativeWebSearchContextSize;
  setCodexNativeWebSearchContextSize: React.Dispatch<React.SetStateAction<CodexNativeWebSearchContextSize>>;
  codexNativeWebSearchAllowedDomainsInput: string;
  setCodexNativeWebSearchAllowedDomainsInput: StringSetter;
  apiKeyInput: string;
  setApiKeyInput: StringSetter;
  webSearchPrimaryModel: WebSearchModelId;
  setWebSearchPrimaryModel: React.Dispatch<React.SetStateAction<WebSearchModelId>>;
  getGeminiApiPrimaryModel: () => GeminiRestModelId;
  setGeminiApiPrimaryModel: (model: GeminiRestModelId) => void;
  getGeminiCliPrimaryModel: () => GeminiRestModelId;
  setGeminiCliPrimaryModel: (model: GeminiRestModelId) => void;
  geminiCliFallbackModels: GeminiRestModelId[];
  toggleGeminiCliFallbackModel: (model: GeminiRestModelId) => void;
  streamingEnabled: boolean;
  setStreamingEnabled: BoolSetter;
  autoStructureApplyComments: boolean;
  setAutoStructureApplyComments: BoolSetter;
  economyMode: boolean;
  setEconomyMode: BoolSetter;
  useEvaluator: boolean;
  setUseEvaluator: BoolSetter;
  useCrossRef: boolean;
  setUseCrossRef: BoolSetter;
  useRefCorrection: boolean;
  setUseRefCorrection: BoolSetter;
  useCitationCorrection: boolean;
  setUseCitationCorrection: BoolSetter;
  autoStructureChunkSize: number;
  setAutoStructureChunkSize: React.Dispatch<React.SetStateAction<number>>;
  handleClearCache: () => void | Promise<void>;
  isClearingCache: boolean;
  cacheActionMessage: string | null;
}

function ToggleRow({
  title,
  detail,
  value,
  onToggle,
  activeClass = 'bg-blue-600',
  className = 'mt-3 rounded-xl border border-neutral-200',
}: {
  title: string;
  detail: string;
  value: boolean;
  onToggle: () => void;
  activeClass?: string;
  className?: string;
}) {
  return (
    <div className={`flex items-center justify-between p-3 ${className}`}>
      <div>
        <p className="text-sm font-medium">{title}</p>
        <p className="text-xs text-neutral-500">{detail}</p>
      </div>
      <button
        onClick={onToggle}
        className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 focus:outline-none ${value ? activeClass : 'bg-neutral-300'}`}
      >
        <span className={`inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ${value ? 'translate-x-5' : 'translate-x-0'}`} />
      </button>
    </div>
  );
}

export function SettingsModal(props: SettingsModalProps) {
  const {
    isOpen,
    onClose,
    onSave,
    apiKeySaved,
    aiProvider,
    setAiProvider,
    citationStyle,
    setCitationStyle,
    apaPaperType,
    setApaPaperType,
    settingsSectionsOpen,
    toggleSettingsSection,
    githubCopilotTokenInput,
    setGithubCopilotTokenInput,
    githubCopilotSessionTone,
    hasGitHubCopilotSession,
    githubCopilotAuthState,
    githubCopilotSessionLabel,
    githubCopilotSessionMessage,
    handleStartGitHubCopilotLogin,
    githubCopilotModel,
    setGithubCopilotModel,
    githubCopilotReasoningEffort,
    setGithubCopilotReasoningEffort,
    claudeCodePath,
    setClaudeCodePath,
    claudeCodeModel,
    setClaudeCodeModel,
    claudeEffortLevel,
    setClaudeEffortLevel,
    cliUseApiForWebTools,
    setCliUseApiForWebTools,
    cliFallbackToApiEnabled,
    setCliFallbackToApiEnabled,
    zaiModel,
    setZaiModel,
    zaiApiKeyInput,
    setZaiApiKeyInput,
    zaiWebSearchBackend,
    setZaiWebSearchBackend,
    deepseekModel,
    setDeepseekModel,
    deepseekApiKeyInput,
    setDeepseekApiKeyInput,
    ollamaBaseUrl,
    setOllamaBaseUrl,
    ollamaModelInput,
    setOllamaModelInput,
    codexModelInput,
    setCodexModelInput,
    codexReasoningEffort,
    setCodexReasoningEffort,
    codexTextVerbosity,
    setCodexTextVerbosity,
    codexTokenInput,
    setCodexTokenInput,
    codexManagedWebSearchEnabled,
    setCodexManagedWebSearchEnabled,
    codexNativeWebSearchEnabled,
    setCodexNativeWebSearchEnabled,
    codexNativeWebSearchMode,
    setCodexNativeWebSearchMode,
    codexNativeWebSearchContextSize,
    setCodexNativeWebSearchContextSize,
    codexNativeWebSearchAllowedDomainsInput,
    setCodexNativeWebSearchAllowedDomainsInput,
    apiKeyInput,
    setApiKeyInput,
    webSearchPrimaryModel,
    setWebSearchPrimaryModel,
    getGeminiApiPrimaryModel,
    setGeminiApiPrimaryModel,
    getGeminiCliPrimaryModel,
    setGeminiCliPrimaryModel,
    geminiCliFallbackModels,
    toggleGeminiCliFallbackModel,
    streamingEnabled,
    setStreamingEnabled,
    autoStructureApplyComments,
    setAutoStructureApplyComments,
    economyMode,
    setEconomyMode,
    useEvaluator,
    setUseEvaluator,
    useCrossRef,
    setUseCrossRef,
    useRefCorrection,
    setUseRefCorrection,
    useCitationCorrection,
    setUseCitationCorrection,
    autoStructureChunkSize,
    setAutoStructureChunkSize,
    handleClearCache,
    isClearingCache,
    cacheActionMessage,
  } = props;

  const providerLabel =
    aiProvider === 'gemini-api'
      ? 'Gemini API oficial'
      : aiProvider === 'gemini-cli'
        ? 'Gemini CLI (OAuth)'
        : aiProvider === 'claude-code'
          ? 'Claude Code (CLI local)'
          : aiProvider === 'zai'
            ? 'Z.AI (GLM)'
          : aiProvider === 'openai-codex'
            ? 'GPT Codex (ChatGPT backend)'
            : aiProvider === 'ollama'
              ? 'Ollama (local/cloud)'
              : aiProvider === 'deepseek'
                ? 'DeepSeek (API)'
                : 'GitHub Copilot (VS Code / OpenAI-compatible)';

  // Estado local para el descubrimiento de modelos Ollama
  const [ollamaDiscovering, setOllamaDiscovering] = useState(false);
  const [ollamaDiscoveredModels, setOllamaDiscoveredModels] = useState<string[]>([]);
  const [ollamaDiscoverError, setOllamaDiscoverError] = useState<string | null>(null);
  const ollamaModelOptions = buildOllamaModelOptions(ollamaModelInput, ollamaDiscoveredModels);
  const githubCopilotReasoningEffortOptions = getGitHubCopilotReasoningEffortOptions(githubCopilotModel);
  const [codexDiscoveredModels, setCodexDiscoveredModels] = useState<string[]>([]);
  const codexModelOptions = Array.from(new Set([codexModelInput, ...codexDiscoveredModels, ...CODEX_MODEL_OPTIONS].filter(Boolean)));
  const [codexAuthStatus, setCodexAuthStatus] = useState<CodexAuthStatus | null>(null);
  const [codexAuthStatusLoading, setCodexAuthStatusLoading] = useState(false);
  const [codexAuthCheckedAt, setCodexAuthCheckedAt] = useState<number | null>(null);
  const [codexAuthCheckMessage, setCodexAuthCheckMessage] = useState<string | null>(null);

  const checkCodexAuth = useCallback(async () => {
    setCodexAuthStatusLoading(true);
    setCodexAuthCheckMessage('Comprobando la sesión local…');
    try {
      const response = await fetch('/api/codex-auth', { cache: 'no-store' });
      const payload = await response.json() as CodexAuthStatus;
      if (!response.ok) {
        throw new Error(payload.error || `La comprobación respondió con HTTP ${response.status}.`);
      }
      setCodexAuthStatus(payload);
      setCodexAuthCheckedAt(Date.now());
      setCodexAuthCheckMessage(payload.authenticated ? 'Sesión lista para usar.' : 'No hay una sesión local activa.');
    } catch (error) {
      setCodexAuthStatus({
        authenticated: false,
        accountIdPresent: false,
        refreshable: false,
        error: error instanceof Error ? error.message : 'No se pudo comprobar la sesión local.',
      });
      setCodexAuthCheckedAt(Date.now());
      setCodexAuthCheckMessage('No se pudo comprobar la sesión.');
    } finally {
      setCodexAuthStatusLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen || aiProvider !== 'openai-codex') return;
    void checkCodexAuth();
  }, [aiProvider, checkCodexAuth, isOpen]);

  useEffect(() => {
    if (!isOpen || aiProvider !== 'openai-codex') return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch('/api/codex-models', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ codexToken: codexTokenInput.trim() || undefined }),
        });
        if (!res.ok) return;
        const payload = await res.json() as { models?: Array<{ id?: string }> };
        const models = (payload.models ?? [])
          .map(model => model.id?.trim())
          .filter((model): model is string => Boolean(model));
        if (!cancelled && models.length > 0) {
          setCodexDiscoveredModels(models);
        }
      } catch {
        // El selector conserva los modelos estáticos si la cuenta/backend no expone catálogo.
      }
    })();
    return () => { cancelled = true; };
  }, [aiProvider, codexTokenInput, isOpen]);

  const updateOllamaBaseUrl = (value: string) => {
    setOllamaBaseUrl(value);
    if (typeof window !== 'undefined') {
      localStorage.setItem('apa-ollama-base-url', value.trim());
    }
  };

  const updateOllamaModel = (value: string) => {
    setOllamaModelInput(value);
    if (typeof window !== 'undefined') {
      localStorage.setItem('apa-ollama-model', value.trim());
    }
  };

  const handleDiscoverOllamaModels = async () => {
    setOllamaDiscovering(true);
    setOllamaDiscoverError(null);
    try {
      const models = await fetchOllamaModels(ollamaBaseUrl || OLLAMA_DEFAULT_BASE_URL);
      const discoveredNames = Array.from(new Set(models.map(model => model.name.trim()).filter(Boolean)));
      if (discoveredNames.length === 0) {
        setOllamaDiscoverError('No se encontraron modelos. ¿Está corriendo ollama serve?');
      } else {
        setOllamaDiscoveredModels(discoveredNames);
        if (!ollamaModelInput.trim()) {
          updateOllamaModel(discoveredNames[0]);
        }
      }
    } catch {
      setOllamaDiscoverError('Error al conectar con Ollama.');
    } finally {
      setOllamaDiscovering(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-black/40 backdrop-blur-[2px] px-4 py-6">
      <div className="min-h-full flex items-start justify-center py-2 sm:items-center">
        <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md h-[calc(100dvh-5rem)] max-h-[calc(100dvh-5rem)] p-6 flex min-h-0 flex-col gap-5 overflow-hidden">
          <div className="shrink-0 flex items-center justify-between">
            <h2 className="text-lg font-semibold">Configuración de IA</h2>
            <button onClick={onClose} className="p-1 rounded-lg text-neutral-500 hover:text-neutral-700 hover:bg-neutral-100 transition-all">
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pr-1 space-y-3">
            <div className="shrink-0 rounded-xl border border-neutral-200 overflow-hidden">
              <button
                onClick={() => toggleSettingsSection('provider')}
                className="w-full flex items-center justify-between px-4 py-3 text-left hover:bg-neutral-50 transition-all"
              >
                <div>
                  <p className="text-sm font-medium">Proveedor</p>
                  <p className="text-xs text-neutral-500">{providerLabel}</p>
                </div>
                <ChevronDown className={`w-4 h-4 text-neutral-500 transition-transform ${settingsSectionsOpen.provider ? 'rotate-180' : ''}`} />
              </button>
              {settingsSectionsOpen.provider && (
                <div className="px-4 pb-4 flex flex-col gap-2 border-t border-neutral-100">
                  {[
                    ['gemini-api', 'Gemini API oficial', 'Usa tu propia API key de Google AI Studio, sin límites de OAuth.'],
                    ['gemini-cli', 'Gemini CLI (OAuth)', 'Usa la sesión iniciada en Gemini CLI. Requiere gemini auth login.'],
                    ['github-copilot', 'GitHub Copilot', 'Usa el endpoint OpenAI-compatible de Copilot.'],
                    ['claude-code', 'Claude Code (CLI local)', 'Usa la instalación local de Claude Code.'],
                    ['zai', 'Z.AI (GLM)', 'Usa los modelos GLM-5/GLM-4 de Z.AI.'],
                    ['openai-codex', 'GPT Codex', 'Usa el backend de ChatGPT (chatgpt.com).'],
                    ['ollama', 'Ollama (local/cloud)', 'Modelos locales o cloud: llama, gemma, deepseek y más. Sin API key.'],
                    ['deepseek', 'DeepSeek', 'DeepSeek Chat y Reasoner vía API oficial. OpenAI-compatible.'],
                  ].map(([value, title, description], index) => (
                    <label key={value} className={`flex items-start gap-3 p-3 rounded-xl border border-neutral-200 cursor-pointer hover:bg-neutral-50 transition-all ${index === 0 ? 'mt-3' : ''}`}>
                      <input
                        type="radio"
                        name="provider"
                        value={value}
                        checked={aiProvider === value}
                        onChange={() => setAiProvider(value as AiProviderId)}
                        className="mt-0.5 accent-blue-600"
                      />
                      <div>
                        <p className="text-sm font-medium">{title}</p>
                        <p className="text-xs text-neutral-500">{description}</p>
                      </div>
                    </label>
                  ))}
                </div>
              )}
            </div>

            <div className="shrink-0 rounded-xl border border-neutral-200 overflow-hidden">
              <button
                onClick={() => toggleSettingsSection('access')}
                className="w-full flex items-center justify-between px-4 py-3 text-left hover:bg-neutral-50 transition-all"
              >
                <div>
                  <p className="text-sm font-medium">Acceso y claves</p>
                  <p className="text-xs text-neutral-500">API key principal o auxiliar según el proveedor.</p>
                </div>
                <ChevronDown className={`w-4 h-4 text-neutral-500 transition-transform ${settingsSectionsOpen.access ? 'rotate-180' : ''}`} />
              </button>
              {settingsSectionsOpen.access && (
                <div className="px-4 pb-4 flex flex-col gap-3 border-t border-neutral-100">
                  {aiProvider === 'github-copilot' && (
                    <>
                      <div className="flex flex-col gap-1.5 mt-3">
                        <label className="text-sm font-medium text-neutral-700" htmlFor="github-copilot-token-input">Token GitHub para Copilot</label>
                        <input id="github-copilot-token-input" type="password" value={githubCopilotTokenInput} onChange={e => setGithubCopilotTokenInput(e.target.value)} placeholder="Opcional: ghu_..., github_pat_..." className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-blue-400" />
                      </div>
                      <div className={`flex flex-col gap-2 rounded-xl border p-3 transition-colors ${githubCopilotSessionTone}`}>
                        <div className="flex items-center justify-between gap-3">
                          <div>
                            <div className="flex items-center gap-2">
                              <p className="text-sm font-medium text-neutral-700">Login GitHub para Copilot</p>
                              <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium ${hasGitHubCopilotSession ? 'bg-emerald-100 text-emerald-700' : githubCopilotAuthState?.status === 'authorizing' ? 'bg-blue-100 text-blue-700' : 'bg-neutral-100 text-neutral-600'}`}>{githubCopilotSessionLabel}</span>
                            </div>
                            <p className="text-xs text-neutral-500">{githubCopilotSessionMessage}</p>
                          </div>
                          <button type="button" onClick={handleStartGitHubCopilotLogin} className={`rounded-lg px-3 py-2 text-sm font-medium text-white transition-colors ${hasGitHubCopilotSession ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-blue-600 hover:bg-blue-700'}`}>{hasGitHubCopilotSession ? 'Volver a iniciar' : 'Iniciar login'}</button>
                        </div>
                        {hasGitHubCopilotSession && <div className="rounded-lg border border-emerald-200 bg-white/80 px-3 py-2 text-sm text-emerald-800"><div className="flex items-center gap-2 font-medium"><CheckCircle className="h-4 w-4" />Sesión lista para usar GitHub Copilot</div></div>}
                        {githubCopilotAuthState?.userCode && githubCopilotAuthState?.verificationUri && (
                          <div className="rounded-lg bg-blue-50 border border-blue-100 p-3 text-sm text-neutral-700">
                            <p className="font-medium text-neutral-800">1. Abre este enlace</p>
                            <a href={githubCopilotAuthState.verificationUri} target="_blank" rel="noreferrer" className="text-blue-700 underline break-all">{githubCopilotAuthState.verificationUri}</a>
                            <p className="mt-2 font-medium text-neutral-800">2. Ingresa este código</p>
                            <p className="mt-1 inline-flex rounded-md bg-white border border-blue-200 px-3 py-2 font-mono text-base tracking-widest">{githubCopilotAuthState.userCode}</p>
                            <p className="mt-2 text-xs text-neutral-500">{githubCopilotAuthState.message}</p>
                          </div>
                        )}
                      </div>
                      <div className="flex flex-col gap-1.5">
                        <label className="text-sm font-medium text-neutral-700" htmlFor="github-copilot-model-input">Modelo de Copilot</label>
                        <select
                          id="github-copilot-model-input"
                          value={githubCopilotModel}
                          onChange={e => {
                            const nextModel = e.target.value as GitHubCopilotModelId;
                            setGithubCopilotModel(nextModel);
                            const normalized = normalizeGitHubCopilotReasoningEffort(nextModel, githubCopilotReasoningEffort);
                            if (normalized) setGithubCopilotReasoningEffort(normalized);
                          }}
                          className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400 bg-white"
                        >
                          {GITHUB_COPILOT_MODEL_OPTIONS.map(model => <option key={model} value={model}>{model}</option>)}
                        </select>
                      </div>
                      {githubCopilotReasoningEffortOptions.length > 0 && (
                        <div className="flex flex-col gap-1.5">
                          <label className="text-sm font-medium text-neutral-700" htmlFor="github-copilot-reasoning-effort-input">Thinking effort</label>
                          <select
                            id="github-copilot-reasoning-effort-input"
                            value={githubCopilotReasoningEffort}
                            onChange={e => setGithubCopilotReasoningEffort(e.target.value as GitHubCopilotReasoningEffort)}
                            className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400 bg-white"
                          >
                            <option value="low">Bajo</option>
                            <option value="medium">Medio</option>
                            <option value="high">Alto</option>
                            {githubCopilotReasoningEffortOptions.includes('xhigh') && <option value="xhigh">Extremadamente alto</option>}
                          </select>
                          <p className="text-xs text-neutral-500">Solo aparece en modelos de Copilot con razonamiento configurable.</p>
                        </div>
                      )}
                    </>
                  )}

                  {aiProvider === 'claude-code' && (
                    <>
                      <div className="flex flex-col gap-1.5 mt-3"><label className="text-sm font-medium text-neutral-700" htmlFor="claude-code-path-input">Ruta al ejecutable <span className="font-mono bg-neutral-100 px-1 rounded">claude</span></label><input id="claude-code-path-input" type="text" value={claudeCodePath} onChange={e => setClaudeCodePath(e.target.value)} placeholder="Dejar vacío para usar 'claude' del PATH" className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-blue-400" /></div>
                      <div className="flex flex-col gap-1.5"><label className="text-sm font-medium text-neutral-700" htmlFor="claude-code-model-input">Modelo Claude Code</label><select id="claude-code-model-input" value={claudeCodeModel} onChange={e => setClaudeCodeModel(e.target.value as ClaudeCodeModelId)} className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400 bg-white">{CLAUDE_CODE_MODEL_OPTIONS.map(model => <option key={model} value={model}>{model}</option>)}</select></div>
                      <div className="flex flex-col gap-1.5"><label className="text-sm font-medium text-neutral-700" htmlFor="claude-effort-level-input">Nivel de esfuerzo</label><select id="claude-effort-level-input" value={claudeEffortLevel} onChange={e => setClaudeEffortLevel(e.target.value as 'low' | 'normal' | 'high')} className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400 bg-white"><option value="low">Bajo (más barato)</option><option value="normal">Normal</option><option value="high">Alto (más costoso)</option></select></div>
                    </>
                  )}

                  {aiProvider === 'gemini-cli' && (
                    <>
                      <ToggleRow title="Usar API auxiliar para herramientas web" detail="Permite que Gemini CLI use tu API key solo para búsqueda en internet y herramientas REST." value={cliUseApiForWebTools} onToggle={() => setCliUseApiForWebTools(v => !v)} className="mt-3 rounded-xl border border-neutral-200" />
                      <ToggleRow title="Usar Gemini API si Gemini CLI falla" detail="Si todos los modelos OAuth fallan por límite o indisponibilidad, hace un úúltimo intento por Gemini API." value={cliFallbackToApiEnabled} onToggle={() => setCliFallbackToApiEnabled(v => !v)} className="rounded-xl border border-neutral-200" />
                    </>
                  )}

                  {aiProvider === 'zai' && (
                    <>
                      <div className="flex flex-col gap-1.5 mt-3"><label className="text-sm font-medium text-neutral-700" htmlFor="zai-model-input">Modelo Z.AI</label><select id="zai-model-input" value={zaiModel} onChange={e => setZaiModel(e.target.value as ZaiModelId)} className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400 bg-white">{ZAI_MODEL_OPTIONS.map(model => <option key={model} value={model}>{model.replace('glm-', 'GLM-').replace('-', ' ')}</option>)}</select></div>
                      <div className="flex flex-col gap-1.5 mt-3"><label className="text-sm font-medium text-neutral-700" htmlFor="zai-api-key-input">API Key (Z.AI / BigModel)</label><input id="zai-api-key-input" type="password" value={zaiApiKeyInput} onChange={e => setZaiApiKeyInput(e.target.value)} placeholder="..." className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-blue-400" /></div>
                      <div className="flex flex-col gap-1.5 mt-3">
                        <label className="text-sm font-medium text-neutral-700" htmlFor="zai-web-search-backend">Búsqueda web del editor</label>
                        <select
                          id="zai-web-search-backend"
                          value={zaiWebSearchBackend}
                          onChange={e => {
                            const value = e.target.value === 'gemini' ? 'gemini' : DEFAULT_ZAI_WEB_SEARCH_BACKEND;
                            setZaiWebSearchBackend(value);
                            localStorage.setItem('apa-zai-web-search-backend', value);
                          }}
                          className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400 bg-white"
                        >
                          <option value="zai">Z.AI Web Search nativa</option>
                          <option value="gemini">Gemini API (auxiliar)</option>
                        </select>
                        <p className="text-xs text-neutral-500">Elige si la herramienta <code className="bg-neutral-100 px-1 rounded">web_search</code> usa el buscador nativo de Z.AI o el backend auxiliar de Gemini.</p>
                      </div>
                    </>
                  )}

                  {aiProvider === 'ollama' && (
                    <>
                      <div className="flex flex-col gap-1.5 mt-3">
                        <label className="text-sm font-medium text-neutral-700" htmlFor="ollama-base-url-input">URL del servidor Ollama</label>
                        <input
                          id="ollama-base-url-input"
                          type="text"
                          value={ollamaBaseUrl}
                          onChange={e => updateOllamaBaseUrl(e.target.value)}
                          placeholder={OLLAMA_DEFAULT_BASE_URL}
                          className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-blue-400"
                        />
                        <p className="text-xs text-neutral-500">Usa la URL nativa (sin <code className="bg-neutral-100 px-1 rounded">/v1</code>). Ej: <code className="bg-neutral-100 px-1 rounded">http://127.0.0.1:11434</code></p>
                      </div>
                      <div className="flex flex-col gap-1.5">
                        <div className="flex items-center justify-between">
                          <label className="text-sm font-medium text-neutral-700" htmlFor="ollama-model-input">Modelo</label>
                          <button
                            type="button"
                            onClick={handleDiscoverOllamaModels}
                            disabled={ollamaDiscovering}
                            className="flex items-center gap-1 text-xs text-blue-600 hover:text-blue-800 disabled:opacity-50"
                          >
                            {ollamaDiscovering
                              ? <Loader2 className="w-3 h-3 animate-spin" />
                              : <RefreshCw className="w-3 h-3" />}
                            Detectar modelos
                          </button>
                        </div>
                        <input
                          id="ollama-model-input"
                          type="text"
                          value={ollamaModelInput}
                          onChange={e => updateOllamaModel(e.target.value)}
                          placeholder={OLLAMA_DEFAULT_MODEL}
                          className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-blue-400"
                        />
                        {ollamaDiscoveredModels.length > 0 && (
                          <div className="space-y-1">
                            <label className="text-xs text-neutral-500" htmlFor="ollama-detected-models">
                              Modelos detectados
                            </label>
                            <select
                              id="ollama-detected-models"
                              value={ollamaModelOptions.includes(ollamaModelInput) ? ollamaModelInput : ''}
                              onChange={e => updateOllamaModel(e.target.value)}
                              className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400 bg-white"
                            >
                              <option value="" disabled>Selecciona un modelo detectado</option>
                              {ollamaModelOptions.map(model => <option key={model} value={model}>{model}</option>)}
                            </select>
                          </div>
                        )}
                        {ollamaDiscoverError && <p className="text-xs text-red-500">{ollamaDiscoverError}</p>}
                        {ollamaDiscoveredModels.length === 0 && !ollamaDiscoverError && (
                          <p className="text-xs text-neutral-500">
                            Modelos sugeridos: {OLLAMA_SUGGESTED_MODELS.slice(0, 4).join(', ')}…
                            Instala con <code className="bg-neutral-100 px-1 rounded">ollama pull llama3.3</code>
                          </p>
                        )}
                      </div>
                      <div className="rounded-lg bg-blue-50 border border-blue-100 px-3 py-2 text-xs text-blue-800">
                        Sin API key — cualquier valor sirve. Asegúrate de que <code className="font-mono">ollama serve</code> esté corriendo.
                      </div>
                    </>
                  )}

                  {aiProvider === 'deepseek' && (
                    <>
                      <div className="flex flex-col gap-1.5 mt-3">
                        <label className="text-sm font-medium text-neutral-700" htmlFor="deepseek-model-input">Modelo DeepSeek</label>
                        <select
                          id="deepseek-model-input"
                          value={deepseekModel}
                          onChange={e => {
                            setDeepseekModel(e.target.value as DeepSeekModelId);
                            localStorage.setItem('apa-deepseek-model', e.target.value);
                          }}
                          className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400 bg-white"
                        >
                          {DEEPSEEK_MODEL_OPTIONS.map(model => (
                            <option key={model} value={model}>
                              {model === 'deepseek-v4-flash' ? 'DeepSeek V4 Flash (actual, recomendado)' :
                               'DeepSeek V4 Pro (alto rendimiento)'}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="flex flex-col gap-1.5">
                        <label className="text-sm font-medium text-neutral-700" htmlFor="deepseek-api-key-input">API Key (DeepSeek)</label>
                        <input
                          id="deepseek-api-key-input"
                          type="password"
                          value={deepseekApiKeyInput}
                          onChange={e => {
                            setDeepseekApiKeyInput(e.target.value);
                          }}
                          placeholder="sk-..."
                          className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-blue-400"
                        />
                      </div>
                      <div className="rounded-lg bg-blue-50 border border-blue-100 px-3 py-2 text-xs text-blue-800">
                        API key en <a href="https://platform.deepseek.com/api_keys" target="_blank" rel="noreferrer" className="underline">platform.deepseek.com</a>. Las sesiones antiguas con deepseek-chat/deepseek-reasoner se migran a V4 Flash.
                      </div>
                    </>
                  )}

                  {aiProvider === 'openai-codex' && (
                    <>
                      <div className="flex flex-col gap-1.5 mt-3"><label className="text-sm font-medium text-neutral-700" htmlFor="codex-model-input">Modelo Codex</label><select id="codex-model-input" value={codexModelInput} onChange={e => { setCodexModelInput(e.target.value); localStorage.setItem('apa-codex-model', e.target.value); }} className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400 bg-white">{codexModelOptions.map(model => <option key={model} value={model}>{model}</option>)}</select></div>
                      <div className="flex flex-col gap-1.5"><label className="text-sm font-medium text-neutral-700" htmlFor="codex-reasoning-effort-input">Nivel de razonamiento</label><select id="codex-reasoning-effort-input" value={codexReasoningEffort} onChange={e => { const value = e.target.value as CodexReasoningEffort; setCodexReasoningEffort(value); localStorage.setItem('apa-codex-reasoning-effort', value); }} className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400 bg-white"><option value="low">Bajo</option><option value="medium">Medio</option><option value="high">Alto</option><option value="xhigh">Extremadamente alto</option></select></div>
                      <div className="flex flex-col gap-1.5"><label className="text-sm font-medium text-neutral-700" htmlFor="codex-text-verbosity-input">Nivel de detalle</label><select id="codex-text-verbosity-input" value={codexTextVerbosity} onChange={e => { const value = e.target.value as CodexTextVerbosity; setCodexTextVerbosity(value); localStorage.setItem('apa-codex-text-verbosity', value); }} className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400 bg-white"><option value="low">Bajo</option><option value="medium">Medio</option><option value="high">Alto</option></select></div>
                      <div className={`rounded-xl border p-3 ${codexAuthStatus?.authenticated ? 'border-emerald-200 bg-emerald-50' : 'border-amber-200 bg-amber-50'}`}>
                        <div className="flex items-start justify-between gap-3">
                          <div>
                            <p className="text-sm font-medium text-neutral-800">Sesión de Codex</p>
                            <p className="text-xs text-neutral-600 mt-1">
                              {codexAuthStatus?.authenticated
                                ? 'Sesión local detectada. Se reutiliza y se refresca automáticamente; no tienes que pegar tokens.'
                                : 'No se detectó una sesión local. Ejecuta codex login una sola vez y vuelve a revisar.'}
                            </p>
                          </div>
                          <button type="button" onClick={() => void checkCodexAuth()} disabled={codexAuthStatusLoading} className="inline-flex items-center gap-1 rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-50 disabled:opacity-60">
                            {codexAuthStatusLoading && <Loader2 size={13} className="animate-spin" />}
                            {codexAuthStatusLoading ? 'Comprobando…' : 'Revisar'}
                          </button>
                        </div>
                        {codexAuthCheckMessage && <p className={`mt-2 text-xs ${codexAuthStatus?.authenticated ? 'text-emerald-700' : codexAuthStatus?.error ? 'text-red-700' : 'text-neutral-600'}`}>{codexAuthCheckMessage}</p>}
                        {codexAuthCheckedAt && <p className="mt-1 text-[11px] text-neutral-500">Última revisión: {new Date(codexAuthCheckedAt).toLocaleTimeString()}</p>}
                        {codexAuthStatus?.authenticated && <p className="mt-1 text-[11px] text-neutral-500">Origen: {codexAuthStatus.source === 'auth-file' || codexAuthStatus.source === 'refreshed-auth-file' ? 'archivo local de Codex' : codexAuthStatus.source === 'env-token' ? 'variable de entorno' : 'credenciales configuradas'}{codexAuthStatus.refreshable ? ' · renovable' : ''}</p>}
                        {codexAuthStatus?.error && <p className="mt-2 text-xs text-red-700">{codexAuthStatus.error}</p>}
                        {!codexAuthStatus?.authenticated && <a href="https://developers.openai.com/codex/auth/" target="_blank" rel="noreferrer" className="mt-2 inline-block text-xs text-blue-700 underline">Ver cómo iniciar sesión con Codex</a>}
                      </div>
                      <div className="flex flex-col gap-1.5"><label className="text-sm font-medium text-neutral-700" htmlFor="codex-token-input">Token OAuth manual (opcional)</label><input id="codex-token-input" type="password" value={codexTokenInput} onChange={e => setCodexTokenInput(e.target.value)} placeholder="Déjalo vacío para usar la sesión de codex login" autoComplete="off" className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-blue-400" /><p className="text-xs text-neutral-500">El token escrito aquí solo se usa como override temporal y no se guarda en el navegador.</p></div>
                      <ToggleRow title="Búsqueda web gestionada (Editor)" detail="Permite usar la herramienta web_search del editor (Google/CrossRef) cuando Codex la pida." value={codexManagedWebSearchEnabled} onToggle={() => setCodexManagedWebSearchEnabled(v => !v)} className="rounded-xl border border-neutral-200" />
                      <ToggleRow title="Búsqueda web nativa (Codex)" detail="Inyecta el tool nativo web_search en el payload de Codex usando el modo configurado." value={codexNativeWebSearchEnabled} onToggle={() => setCodexNativeWebSearchEnabled(v => !v)} className="rounded-xl border border-neutral-200" />
                      <div className={codexNativeWebSearchEnabled ? 'grid gap-3' : 'grid gap-3 opacity-50 pointer-events-none'}>
                        <div className="flex flex-col gap-1.5"><label className="text-sm font-medium text-neutral-700" htmlFor="codex-native-web-search-mode">Modo de búsqueda nativa</label><select id="codex-native-web-search-mode" value={codexNativeWebSearchMode} onChange={e => { const value = e.target.value as CodexNativeWebSearchMode; setCodexNativeWebSearchMode(value); localStorage.setItem('apa-codex-native-web-search-mode', value); }} className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400 bg-white"><option value="cached">Cached</option><option value="live">Live</option></select></div>
                        <div className="flex flex-col gap-1.5"><label className="text-sm font-medium text-neutral-700" htmlFor="codex-native-web-search-context-size">Contexto de búsqueda</label><select id="codex-native-web-search-context-size" value={codexNativeWebSearchContextSize} onChange={e => { const value = e.target.value as CodexNativeWebSearchContextSize; setCodexNativeWebSearchContextSize(value); localStorage.setItem('apa-codex-native-web-search-context-size', value); }} className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400 bg-white"><option value="low">Bajo</option><option value="medium">Medio</option><option value="high">Alto</option></select></div>
                        <div className="flex flex-col gap-1.5"><label className="text-sm font-medium text-neutral-700" htmlFor="codex-native-web-search-domains">Dominios permitidos</label><textarea id="codex-native-web-search-domains" value={codexNativeWebSearchAllowedDomainsInput} onChange={e => { setCodexNativeWebSearchAllowedDomainsInput(e.target.value); localStorage.setItem('apa-codex-native-web-search-domains', e.target.value); }} placeholder="scholar.google.com, crossref.org, apa.org" rows={3} className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-blue-400 resize-y" /></div>
                      </div>
                    </>
                  )}

                  {(aiProvider === 'gemini-api' || aiProvider === 'github-copilot' || aiProvider === 'claude-code' || aiProvider === 'openai-codex' || aiProvider === 'ollama' || aiProvider === 'deepseek' || (aiProvider === 'gemini-cli' && (cliUseApiForWebTools || cliFallbackToApiEnabled)) || (aiProvider === 'zai' && zaiWebSearchBackend === 'gemini')) && (
                    <>
                      <div className="flex flex-col gap-1.5"><label className="text-sm font-medium text-neutral-700" htmlFor="api-key-input">{aiProvider === 'gemini-api' ? 'API Key (Google AI Studio)' : 'API Key para búsqueda web (Google AI Studio)'}</label><input id="api-key-input" type="password" value={apiKeyInput} onChange={e => setApiKeyInput(e.target.value)} placeholder="AIzaSy..." className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-blue-400" /></div>
                      {(aiProvider === 'github-copilot' || aiProvider === 'claude-code' || aiProvider === 'zai' || aiProvider === 'openai-codex' || aiProvider === 'ollama' || aiProvider === 'deepseek') && <div className="flex flex-col gap-1.5"><label className="text-sm font-medium text-neutral-700" htmlFor="web-search-primary-model">Modelo auxiliar para búsquedas web (Google)</label><select id="web-search-primary-model" value={webSearchPrimaryModel} onChange={e => setWebSearchPrimaryModel(e.target.value as WebSearchModelId)} className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-400">{WEB_SEARCH_MODEL_OPTIONS.map(model => <option key={model} value={model}>{model}</option>)}</select></div>}
                      {aiProvider === 'gemini-api' && <div className="flex flex-col gap-1.5"><label className="text-sm font-medium text-neutral-700" htmlFor="gemini-api-primary-model">Modelo principal de Gemini API (global)</label><select id="gemini-api-primary-model" value={getGeminiApiPrimaryModel()} onChange={e => setGeminiApiPrimaryModel(e.target.value as GeminiRestModelId)} className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-400">{GEMINI_REST_MODEL_OPTIONS.map(model => <option key={model} value={model}>{model}</option>)}</select></div>}
                      {aiProvider === 'gemini-cli' && <div className="flex flex-col gap-1.5"><label className="text-sm font-medium text-neutral-700" htmlFor="gemini-cli-primary-model">Modelo principal de Gemini CLI (global)</label><select id="gemini-cli-primary-model" value={getGeminiCliPrimaryModel()} onChange={e => setGeminiCliPrimaryModel(e.target.value as GeminiRestModelId)} className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-400">{GEMINI_CLI_MODEL_OPTIONS.map(model => <option key={model} value={model}>{model}</option>)}</select></div>}
                    </>
                  )}
                </div>
              )}
            </div>

            <div className="shrink-0 rounded-xl border border-neutral-200 overflow-hidden">
              <button
                onClick={() => toggleSettingsSection('format')}
                className="w-full flex items-center justify-between px-4 py-3 text-left hover:bg-neutral-50 transition-all"
              >
                <div>
                  <p className="text-sm font-medium">Formato del documento</p>
                  <p className="text-xs text-neutral-500">{getCitationStyleOptions().find(option => option.value === citationStyle)?.label ?? 'APA 7'}</p>
                </div>
                <ChevronDown className={`w-4 h-4 text-neutral-500 transition-transform ${settingsSectionsOpen.format ? 'rotate-180' : ''}`} />
              </button>
              {settingsSectionsOpen.format && (
                <div className="px-4 pb-4 border-t border-neutral-100">
                  <div className="flex flex-col gap-1.5 mt-3">
                    <label className="text-sm font-medium text-neutral-700" htmlFor="citation-style-input">Estilo bibliográfico</label>
                    <select
                      id="citation-style-input"
                      value={citationStyle}
                      onChange={event => setCitationStyle(event.target.value as CitationStyle)}
                      className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400 bg-white"
                    >
                      {getCitationStyleOptions().map(option => (
                        <option key={option.value} value={option.value}>{option.label}</option>
                      ))}
                    </select>
                  </div>
                  {citationStyle === 'apa7' && (
                    <div className="flex flex-col gap-1.5 mt-3">
                      <label className="text-sm font-medium text-neutral-700" htmlFor="apa-paper-type-input">Tipo de trabajo APA</label>
                      <select
                        id="apa-paper-type-input"
                        value={apaPaperType}
                        onChange={event => setApaPaperType(event.target.value as ApaPaperType)}
                        className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400 bg-white"
                      >
                        <option value="student">Estudiante</option>
                        <option value="professional">Profesional</option>
                      </select>
                      <p className="text-xs text-neutral-500">El modo profesional activa running head y elementos de portada profesional.</p>
                    </div>
                  )}
                </div>
              )}
            </div>

            {aiProvider === 'gemini-cli' && (
              <div className="shrink-0 rounded-xl border border-neutral-200 overflow-hidden">
                <button onClick={() => toggleSettingsSection('fallback')} className="w-full flex items-center justify-between px-4 py-3 text-left hover:bg-neutral-50 transition-all"><div><p className="text-sm font-medium">Fallback de Gemini CLI</p><p className="text-xs text-neutral-500">{geminiCliFallbackModels.length} modelo(s) activo(s).</p></div><ChevronDown className={`w-4 h-4 text-neutral-500 transition-transform ${settingsSectionsOpen.fallback ? 'rotate-180' : ''}`} /></button>
                {settingsSectionsOpen.fallback && <div className="px-4 pb-4 flex flex-col gap-2 border-t border-neutral-100"><p className="text-xs text-neutral-500 mt-3">Selecciona el orden de modelos que Gemini CLI puede intentar cuando OAuth responda con límite o indisponibilidad.</p>{GEMINI_CLI_MODEL_OPTIONS.map(model => <label key={model} className="flex items-start gap-3 p-2 rounded-lg border border-neutral-200 cursor-pointer hover:bg-neutral-50 transition-all"><input type="checkbox" checked={geminiCliFallbackModels.includes(model)} onChange={() => toggleGeminiCliFallbackModel(model)} className="mt-0.5 accent-blue-600" /><div><p className="text-sm font-medium">{model}</p><p className="text-xs text-neutral-500">{geminiCliFallbackModels[0] === model ? 'Activo · prioridad alta' : geminiCliFallbackModels.includes(model) ? 'Activo' : 'Desactivado'}</p></div></label>)}</div>}
              </div>
            )}

            <div className="shrink-0 rounded-xl border border-neutral-200 overflow-hidden">
              <button onClick={() => toggleSettingsSection('behavior')} className="w-full flex items-center justify-between px-4 py-3 text-left hover:bg-neutral-50 transition-all"><div><p className="text-sm font-medium">Comportamiento</p><p className="text-xs text-neutral-500">streaming y forma de respuesta.</p></div><ChevronDown className={`w-4 h-4 text-neutral-500 transition-transform ${settingsSectionsOpen.behavior ? 'rotate-180' : ''}`} /></button>
              {settingsSectionsOpen.behavior && (
                <div className="px-4 pb-4 border-t border-neutral-100">
                  <ToggleRow title="Respuesta en tiempo real" detail="Muestra el texto mientras se genera. Desactiva si hay errores de JSON." value={streamingEnabled} onToggle={() => setStreamingEnabled(v => !v)} />
                  <ToggleRow title="Aplicar comentarios en Auto-estructurar" detail="Al auto-estructurar, aplica también las correcciones de los comentarios del documento." value={autoStructureApplyComments} onToggle={() => setAutoStructureApplyComments(v => !v)} />
                  <ToggleRow title="Modo económico" detail="Desactiva Verificador, CrossRef y revisiones de IA. Usa fragmentos de 5 000 caracteres (~67% menos llamadas)." value={economyMode} onToggle={() => setEconomyMode(v => !v)} activeClass="bg-amber-500" className="mt-3 rounded-xl border border-amber-200 bg-amber-50" />
                  <div className={economyMode ? 'opacity-40 pointer-events-none' : ''}>
                    <ToggleRow title="Verificador de estructura" detail="Audita el resultado del Actor (1 llamada IA por fragmento)." value={useEvaluator} onToggle={() => setUseEvaluator(v => !v)} />
                    <ToggleRow title="Enriquecimiento CrossRef" detail="Consulta CrossRef para completar metadatos de referencias. Sin coste de IA." value={useCrossRef} onToggle={() => setUseCrossRef(v => !v)} />
                    <ToggleRow title="Revisión de referencias con IA" detail="Corrección APA 7 de la lista de referencias (1 llamada IA total)." value={useRefCorrection} onToggle={() => setUseRefCorrection(v => !v)} />
                    <ToggleRow title="Revisión de citas con IA" detail="Corrige citas intratextuales contra las referencias finales (1 llamada IA total)." value={useCitationCorrection} onToggle={() => setUseCitationCorrection(v => !v)} />
                    <div className="flex items-center justify-between p-3 mt-3 rounded-xl border border-neutral-200"><div><p className="text-sm font-medium">Tamaño de fragmento</p><p className="text-xs text-neutral-500">Fragmentos más grandes = menos llamadas, menor precisión.</p></div><select value={autoStructureChunkSize} onChange={e => setAutoStructureChunkSize(Number(e.target.value))} className="text-sm border border-neutral-300 rounded-lg px-2 py-1 bg-white"><option value={3000}>3 000 chars (preciso)</option><option value={5000}>5 000 chars (normal)</option><option value={7000}>7 000 chars (rápido)</option></select></div>
                  </div>
                </div>
              )}
            </div>

            <div className="shrink-0 rounded-xl border border-neutral-200 overflow-hidden">
              <button onClick={() => toggleSettingsSection('cache')} className="w-full flex items-center justify-between px-4 py-3 text-left hover:bg-neutral-50 transition-all"><div><p className="text-sm font-medium">Cache del servidor</p><p className="text-xs text-neutral-500">Limpieza manual de resultados guardados.</p></div><ChevronDown className={`w-4 h-4 text-neutral-500 transition-transform ${settingsSectionsOpen.cache ? 'rotate-180' : ''}`} /></button>
              {settingsSectionsOpen.cache && <div className="px-4 pb-4 border-t border-neutral-100"><div className="flex flex-col gap-2 p-3 mt-3 rounded-xl border border-neutral-200"><div><p className="text-sm font-medium">Cache del servidor</p><p className="text-xs text-neutral-500">Borra los resultados guardados de Auto-Estructurar y revisiones para forzar un reprocesado completo.</p></div><div className="flex items-center justify-between gap-3"><button onClick={handleClearCache} disabled={isClearingCache} className="px-3 py-2 rounded-lg border border-neutral-300 text-sm text-neutral-700 hover:bg-neutral-50 transition-all disabled:opacity-60 disabled:cursor-not-allowed flex items-center gap-2">{isClearingCache ? <><Loader2 className="w-4 h-4 animate-spin" /> Limpiando...</> : 'Limpiar cache'}</button>{cacheActionMessage && <p className="text-xs text-neutral-500 text-right">{cacheActionMessage}</p>}</div></div></div>}
            </div>
          </div>

          <div className="shrink-0 flex justify-end gap-2 pt-1">
            <button onClick={onClose} className="px-4 py-2 rounded-lg border border-neutral-300 text-sm text-neutral-700 hover:bg-neutral-50 transition-all">Cancelar</button>
            <button onClick={onSave} className="px-4 py-2 rounded-lg bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 transition-all flex items-center gap-2">{apiKeySaved ? <><CheckCircle className="w-4 h-4" /> Guardado</> : 'Guardar'}</button>
          </div>
        </div>
      </div>
    </div>
  );
}

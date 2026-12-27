function num(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

export interface Config {
  port: number;
  modelRefreshMs: number;
  requestTimeoutMs: number;
  /** Silence window (ms) after a model fails; 0 disables cooldown. */
  cooldownMs: number;
  referer: string;
  title: string;
}

export function loadConfig(): Config {
  return {
    port: num("PORT", 3000),
    modelRefreshMs: num("MODEL_REFRESH_MS", 60000),
    requestTimeoutMs: num("REQUEST_TIMEOUT_MS", 60000),
    cooldownMs: num("MODEL_COOLDOWN_MS", 600000),
    referer: process.env.OPENROUTER_REFERER || "https://flachesis.org",
    title: process.env.OPENROUTER_TITLE || "OpenCode",
  };
}

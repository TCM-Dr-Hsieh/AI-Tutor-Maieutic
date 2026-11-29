// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * AI 語音辨識的真實 API 測試（SPEC §12.6）：npx tsx scripts/asr-smoke.ts
 *
 * 用 edge-tts（.venv）唸一段中文 → ffmpeg 轉成 16 kHz 單聲道 WAV（和 App 錄音後送出的格式相同）
 * → 送 OpenRouter 的 /audio/transcriptions（預設 qwen/qwen3-asr-1.7b）→ 檢查辨識結果。
 *
 * 金鑰：讀取 .env.local 的 DEV_OPENROUTER_KEY，或環境變數 OPENROUTER_API_KEY。模型：ASR_MODEL。
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { transcribeAudio } from "../src/agent/openrouter";
import { DEFAULT_SETTINGS } from "../src/lib/settings";
import { toTaiwanTraditional } from "../src/lib/zhConvert";

function apiKey(): string {
  if (process.env.OPENROUTER_API_KEY) return process.env.OPENROUTER_API_KEY;
  if (existsSync(".env.local")) {
    const m = /^DEV_OPENROUTER_KEY=(.+)$/m.exec(readFileSync(".env.local", "utf8"));
    if (m) return m[1].trim();
  }
  throw new Error("找不到金鑰：請設定 .env.local 的 DEV_OPENROUTER_KEY");
}

const SENTENCES = ["再生不良性貧血是骨髓造血功能衰竭，三系血球都會減少。", "負負得正，所以負二乘以負三等於六。"];
const KEYWORDS = [
  ["再生不良性貧血", "骨髓", "血球"],
  ["負負得正", "六"],
];

async function main() {
  const model = process.env.ASR_MODEL || DEFAULT_SETTINGS.asrModel;
  const llm = { apiKey: apiKey(), baseUrl: DEFAULT_SETTINGS.baseUrl };
  const dir = "playground/asr-smoke";
  mkdirSync(dir, { recursive: true });
  const py = process.platform === "win32" ? ".venv/Scripts/python.exe" : ".venv/bin/python";
  let failures = 0;
  console.log(`模型：${model}`);
  for (const [i, text] of SENTENCES.entries()) {
    const mp3 = `${dir}/s${i + 1}.mp3`;
    const wav = `${dir}/s${i + 1}.wav`;
    execFileSync(py, ["-m", "edge_tts", "--voice", "zh-TW-HsiaoChenNeural", "--text", text, "--write-media", mp3], { stdio: "ignore" });
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", mp3, "-ac", "1", "-ar", "16000", "-sample_fmt", "s16", wav]);
    const bytes = readFileSync(wav);
    const t0 = Date.now();
    const raw = await transcribeAudio(llm, model, bytes.toString("base64"), "wav", "zh");
    // App 一律把辨識結果轉成繁體（台灣用語）
    const got = await toTaiwanTraditional(raw);
    if (raw !== got) console.log(`  （模型輸出：${raw}）`);
    const ok = KEYWORDS[i].every((k) => got.includes(k));
    if (!ok) failures++;
    console.log(`${ok ? "✓" : "✗"} ${((Date.now() - t0) / 1000).toFixed(1)} 秒，${(bytes.length / 1024).toFixed(0)} KB\n  原文：${text}\n  辨識：${got}`);
  }
  console.log(failures ? `\n有 ${failures} 段沒有通過` : "\n全部通過");
  process.exitCode = failures ? 1 : 0;
}

void main();

// audio-inspector.js — WAVヘッダの全チャンク解析・MP3/M4Aの圧縮音源検査・上限ガード・デモ納品5本の合成生成を担当するモジュール

import { DELIVERY_SPECS, decodeWav, encodeWav, measureTruePeak } from "./audio-converter.js";
import { lintFileName } from "./filename-linter.js";

/** アップロード安全境界（1本50MB / 合計200MB / 最大50本） */
export const MAX_FILE_BYTES = 50 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 200 * 1024 * 1024;
export const MAX_FILE_COUNT = 50;

const ALLOWED_EXT_RE = /\.(wav|wave|mp3|m4a|aac|ogg|flac)$/i;

/**
 * ドロップ・選択された複数ファイルが「1本50MB・合計200MB・合計50本」の上限内に収まるかを検査する。
 * files: Fileまたは{name,size,type}の配列, existingCount: 既存本数, existingBytes: 既存合計サイズ → 戻り値: { accepted, rejected }
 */
export function validateUploadBatch(files, existingCount = 0, existingBytes = 0) {
  const accepted = [];
  const rejected = [];
  let runningCount = existingCount;
  let runningBytes = existingBytes;

  for (const file of files || []) {
    const name = String(file?.name || "");
    const size = Number(file?.size || 0);
    const type = String(file?.type || "");

    if (!ALLOWED_EXT_RE.test(name) && !type.startsWith("audio/")) {
      rejected.push({ fileName: name || "不明ファイル", reason: "WAV / MP3 / M4A 等の音声ファイルではありません" });
      continue;
    }
    if (size <= 0) {
      rejected.push({ fileName: name, reason: "空のファイル（0バイト）は読み込めません" });
      continue;
    }
    if (size > MAX_FILE_BYTES) {
      rejected.push({ fileName: name, reason: "1本の上限（50MB）を超えています" });
      continue;
    }
    if (runningCount + 1 > MAX_FILE_COUNT) {
      rejected.push({ fileName: name, reason: "一括検査の上限（50本）を超えました" });
      continue;
    }
    if (runningBytes + size > MAX_TOTAL_BYTES) {
      rejected.push({ fileName: name, reason: "合計サイズの上限（200MB）を超えました" });
      continue;
    }

    accepted.push(file);
    runningCount += 1;
    runningBytes += size;
  }

  return { accepted, rejected };
}

/**
 * WAVバイナリの先頭チャンク（RIFF/WAVE/fmt/data）を隅々まで読み、音声仕様を抜き出す。
 * arrayBuffer: ArrayBuffer → 戻り値: WAVヘッダ詳細オブジェクト
 */
export function parseWavHeader(arrayBuffer) {
  if (!arrayBuffer || arrayBuffer.byteLength < 44) {
    throw new Error("WAVヘッダが44バイト未満のため読み取れません。");
  }
  const view = new DataView(arrayBuffer);
  if (readAscii(view, 0, 4) !== "RIFF" || readAscii(view, 8, 4) !== "WAVE") {
    throw new Error("RIFF/WAVEシグネチャが見つかりません。");
  }

  let offset = 12;
  let audioFormat = 0;
  let numChannels = 0;
  let sampleRate = 0;
  let byteRate = 0;
  let blockAlign = 0;
  let bitDepth = 0;
  let isFloat = false;
  let dataOffset = -1;
  let dataSize = 0;
  const chunks = [];

  // RIFF内の部屋（チャンク）を先頭から順番に歩き、サイズ偶数丸め(size % 2)を守って走査する
  while (offset + 8 <= view.byteLength) {
    const id = readAscii(view, offset, 4);
    const size = view.getUint32(offset + 4, true);
    const bodyStart = offset + 8;
    chunks.push(id);

    if (id === "fmt " && size >= 16) {
      audioFormat = view.getUint16(bodyStart, true);
      numChannels = view.getUint16(bodyStart + 2, true);
      sampleRate = view.getUint32(bodyStart + 4, true);
      byteRate = view.getUint32(bodyStart + 8, true);
      blockAlign = view.getUint16(bodyStart + 12, true);
      bitDepth = view.getUint16(bodyStart + 14, true);
      if (audioFormat === 0xFFFE && size >= 40) {
        audioFormat = view.getUint16(bodyStart + 24, true);
      }
      isFloat = audioFormat === 3;
    } else if (id === "data") {
      dataOffset = bodyStart;
      dataSize = size;
      break;
    }
    offset = bodyStart + size + (size % 2);
  }

  const effectiveDataBytes = dataOffset >= 0 ? Math.min(dataSize, view.byteLength - dataOffset) : 0;
  const bytesPerFrame = Math.max(1, numChannels * Math.max(1, bitDepth / 8));
  const numFrames = Math.floor(effectiveDataBytes / bytesPerFrame);
  const durationSec = sampleRate > 0 ? numFrames / sampleRate : 0;

  return {
    isWav: true,
    audioFormat,
    isFloat,
    numChannels,
    sampleRate,
    byteRate,
    blockAlign,
    bitDepth,
    dataOffset,
    dataSize: effectiveDataBytes,
    numFrames,
    durationSec,
    chunks
  };
}

/**
 * 1本の音声データ（WAVまたはMP3/M4A等のデコード済みデータ）を検査し、納品基準とのズレを信号機判定する。
 * params: { fileName, sizeBytes, arrayBuffer, decodedAudio?, targetSpecId? } → 戻り値: 検査結果オブジェクト
 */
export function inspectAudioFile({
  fileName,
  sizeBytes = 0,
  arrayBuffer,
  decodedAudio = null,
  targetSpecId = "48k_24_mono"
}) {
  const targetSpec = DELIVERY_SPECS[targetSpecId] || DELIVERY_SPECS["48k_24_mono"];
  const nameLint = lintFileName(fileName, { targetExt: targetSpec.ext });
  const extMatch = String(fileName || "").match(/\.([^.]+)$/);
  const extLower = extMatch ? extMatch[1].toLowerCase() : "";

  let isWav = false;
  let sampleRate = 0;
  let bitDepth = null;
  let bitDepthSupported = true;
  let bitDepthLabel = "不明";
  let isFloat = false;
  let numChannels = 0;
  let durationSec = 0;
  let channels = null;
  let truePeakDb = -120;
  let clipCount = 0;
  const issues = [];

  // 先頭バイトを見てWAVかどうかを見分け、WAVなら純JSでヘッダ・波形とも完全解析する
  const headerAscii = arrayBuffer && arrayBuffer.byteLength >= 12 ? readAscii(new DataView(arrayBuffer), 0, 4) : "";
  if (headerAscii === "RIFF" && readAscii(new DataView(arrayBuffer), 8, 4) === "WAVE") {
    isWav = true;
    const header = parseWavHeader(arrayBuffer);
    const decoded = decodeWav(arrayBuffer);
    sampleRate = header.sampleRate;
    bitDepth = header.bitDepth;
    isFloat = header.isFloat;
    bitDepthLabel = header.isFloat ? `${header.bitDepth}bit float` : `${header.bitDepth}bit`;
    numChannels = header.numChannels;
    durationSec = header.durationSec;
    channels = decoded.channels;
  } else if (decodedAudio) {
    // MP3 / M4A 等はブラウザ内の AudioContext.decodeAudioData で展開した波形で検査する
    isWav = false;
    sampleRate = decodedAudio.sampleRate;
    numChannels = decodedAudio.channels.length;
    durationSec = decodedAudio.channels[0]?.length ? decodedAudio.channels[0].length / sampleRate : 0;
    channels = decodedAudio.channels;
    bitDepthSupported = false;
    bitDepthLabel = "詳細bit深度非対応";
    issues.push({
      code: "compressed_audio",
      level: "warn",
      message: "MP3等圧縮音源は詳細bit深度非対応（WAV変換して納品形式へ統一可能）"
    });
  } else {
    // Nodeテスト等でデコード前MP3/M4Aを受け取ったときの最小構造検査
    isWav = false;
    bitDepthSupported = false;
    bitDepthLabel = "詳細bit深度非対応";
    issues.push({
      code: "compressed_audio",
      level: "warn",
      message: `MP3等圧縮音源（.${extLower || "audio"}）は詳細bit深度非対応です`
    });
  }

  if (channels && channels.length > 0 && sampleRate > 0) {
    const peakInfo = measureTruePeak(channels, sampleRate);
    truePeakDb = peakInfo.truePeakDb;
    clipCount = peakInfo.clipCount;
  }

  // ── 納品基準との突き合わせチェック（音声仕様） ──
  let audioNeedsConvert = !isWav;

  if (sampleRate > 0 && sampleRate !== targetSpec.sampleRate) {
    audioNeedsConvert = true;
    issues.push({
      code: "sample_rate_mismatch",
      level: "danger",
      message: `周波数不一致: ${(sampleRate / 1000).toFixed(1)}kHz（指定は ${(targetSpec.sampleRate / 1000).toFixed(1)}kHz）`
    });
  }

  if (numChannels > 0 && numChannels !== targetSpec.channels) {
    audioNeedsConvert = true;
    issues.push({
      code: "channel_mismatch",
      level: "danger",
      message: `チャンネル不一致: ${numChannels === 2 ? "Stereo(2ch)混入" : `${numChannels}ch`}（指定は Mono 1ch）`
    });
  }

  if (isWav) {
    if (isFloat) {
      audioNeedsConvert = true;
      issues.push({
        code: "float_bit_depth",
        level: "danger",
        message: "32bit float 検出：スタジオ環境で開けない事故の原因になるため24/16bit整数変換が必要です"
      });
    } else if (bitDepth !== targetSpec.bitDepth) {
      audioNeedsConvert = true;
      issues.push({
        code: "bit_depth_mismatch",
        level: "warn",
        message: `bit深度不一致: ${bitDepth}bit（指定は ${targetSpec.bitDepth}bit）`
      });
    }
  }

  if (clipCount > 0 || truePeakDb > 0) {
    audioNeedsConvert = true;
    issues.push({
      code: "clipping_detected",
      level: "danger",
      message: `音割れ・0dB超過（${truePeakDb} dBTP / ${clipCount}サンプル）：-1.0dBTP安全天井変換を推奨`
    });
  } else if (truePeakDb > -1.0) {
    audioNeedsConvert = true;
    issues.push({
      code: "peak_hot",
      level: "warn",
      message: `ピークやや高め（${truePeakDb} dBTP）：-1.0dBTP以下への安全調整を推奨`
    });
  }

  // ファイル名側の問題も統合して総合信号機レベルを決める
  const allIssues = [...nameLint.issues, ...issues];
  const hasDanger = allIssues.some((i) => i.level === "danger");
  const hasWarn = allIssues.some((i) => i.level === "warn");
  const level = hasDanger ? "danger" : (hasWarn ? "warn" : "ok");

  return {
    fileName,
    sizeBytes: sizeBytes || (arrayBuffer ? arrayBuffer.byteLength : 0),
    isWav,
    extLower,
    sampleRate,
    bitDepth,
    bitDepthSupported,
    bitDepthLabel,
    isFloat,
    numChannels,
    durationSec: Number(durationSec.toFixed(2)),
    truePeakDb,
    clipCount,
    channels,
    nameLint,
    issues: allIssues,
    level,
    needsAudioConvert: audioNeedsConvert,
    needsRenameFix: nameLint.level !== "ok",
    convertedInfo: null
  };
}

/**
 * 既存の検査結果配列に対して目標スペックを変えたときに再判定し直す。
 * inspectedList: inspectAudioFile結果の配列, targetSpecId: 規格ID → 戻り値: 再判定後配列
 */
export function reevaluateInspectedFiles(inspectedList, targetSpecId) {
  return (inspectedList || []).map((item) => {
    const decodedAudio = item.channels ? { sampleRate: item.sampleRate, channels: item.channels } : null;
    if (item.arrayBuffer) {
      const updated = inspectAudioFile({
        fileName: item.fileName,
        sizeBytes: item.sizeBytes,
        arrayBuffer: item.arrayBuffer,
        decodedAudio,
        targetSpecId
      });
      updated.arrayBuffer = item.arrayBuffer;
      updated.id = item.id;
      return updated;
    }
    return item;
  });
}

/**
 * 32bit IEEE float WAV バイナリを組み立てる内部ヘルパー（デモ3番「32bit float過大」生成用）。
 */
function encodeFloat32Wav(channels, sampleRate) {
  const numChannels = channels.length;
  const numFrames = channels[0].length;
  const blockAlign = numChannels * 4;
  const byteRate = sampleRate * blockAlign;
  const dataSize = numFrames * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 3, true); // IEEE Float = 3
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 32, true);
  writeAscii(view, 36, "data");
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < numFrames; i += 1) {
    for (let ch = 0; ch < numChannels; ch += 1) {
      view.setFloat32(offset, channels[ch][i], true);
      offset += 4;
    }
  }
  return buffer;
}

/**
 * デコード済みの実声配列から指定した秒数区間を抜き出し、必要なら別のサンプルレートへ変換（リサンプル）する。
 * mono: 元の1ch波形(Float32Array), srcRate: 元のHz, startSec: 開始秒, endSec: 終了秒, dstRate: 目標Hz → 戻り値: Float32Array
 */
function sliceAndResampleMono(mono, srcRate, startSec, endSec, dstRate = srcRate) {
  const sIdx = Math.max(0, Math.min(mono.length - 1, Math.round(startSec * srcRate)));
  const eIdx = Math.max(sIdx + 1, Math.min(mono.length, Math.round(endSec * srcRate)));
  const srcLen = eIdx - sIdx;

  // 先頭と末尾に 25ms だけ滑らかなフェードを掛け、切り出し時のプチッという雑音を防ぐ
  const fadeSamples = Math.min(Math.floor(srcLen * 0.15), Math.round(srcRate * 0.025));
  const slice = new Float32Array(srcLen);
  for (let i = 0; i < srcLen; i += 1) {
    let env = 1;
    if (fadeSamples > 0) {
      if (i < fadeSamples) env = i / fadeSamples;
      else if (srcLen - 1 - i < fadeSamples) env = (srcLen - 1 - i) / fadeSamples;
    }
    slice[i] = mono[sIdx + i] * env;
  }

  if (dstRate === srcRate) {
    return slice;
  }

  // 線形補間リサンプル（デモ用の 48kHz -> 44.1kHz 再現）
  const dstLen = Math.max(1, Math.round((srcLen * dstRate) / srcRate));
  const out = new Float32Array(dstLen);
  const ratio = srcRate / dstRate;
  for (let i = 0; i < dstLen; i += 1) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const i1 = Math.min(srcLen - 1, i0 + 1);
    const frac = pos - i0;
    out[i] = slice[i0] + (slice[i1] - slice[i0]) * frac;
  }
  return out;
}

/**
 * 波形を目標最大ピークへ正規化（またはあえてクリップ超過）させる内部ヘルパー。
 */
function scalePeak(arr, targetPeak, hardClip = false) {
  let pk = 0;
  for (let i = 0; i < arr.length; i += 1) {
    const a = Math.abs(arr[i]);
    if (a > pk) pk = a;
  }
  const gain = pk > 1e-5 ? targetPeak / pk : 1;
  const out = new Float32Array(arr.length);
  for (let i = 0; i < arr.length; i += 1) {
    let v = arr[i] * gain;
    if (hardClip) {
      v = Math.max(-1.0, Math.min(1.0, v));
    }
    out[i] = v;
  }
  return out;
}

/**
 * デモ用の短い声優セリフ風合成音をメモリ内で生成するフォールバック用ヘルパー（Node単体テスト専用）。
 */
function synthesizeDemoVoice(sampleRate, durationSec, baseFreq, gain, hardClip = false) {
  const len = Math.round(sampleRate * durationSec);
  const arr = new Float32Array(len);
  let phase = 0;

  for (let i = 0; i < len; i += 1) {
    const t = i / sampleRate;
    const progress = i / len;
    const env = Math.min(1, t / 0.06) * Math.min(1, (durationSec - t) / 0.08) *
      (0.55 + 0.45 * Math.sin(progress * Math.PI * 5));
    const f0 = baseFreq + Math.sin(t * 7) * 14 + progress * 18;
    phase += (2 * Math.PI * f0) / sampleRate;

    const wave =
      0.58 * Math.sin(phase) +
      0.28 * Math.sin(phase * 2.1) +
      0.14 * Math.sin(phase * 4.3);
    let sample = wave * env * gain;
    if (hardClip) {
      sample = Math.max(-1.0, Math.min(1.0, sample * 1.45));
    }
    arr[i] = sample;
  }
  return arr;
}

/**
 * 1クリック「5本デモで3秒体験」用の納品WAVファイル群を生成する。
 * realVoiceBuffer が渡された場合は同梱の立花律実声から5つの異なるフレーズを切り出して5パターンの納品ミスを再現する。
 * realVoiceBuffer: 任意の { sampleRate, channels } → 戻り値: Array<{ fileName, arrayBuffer, sizeBytes }>
 */
export function generateDemoDeliveryFiles(realVoiceBuffer = null) {
  let v1;
  let v2L;
  let v2R;
  let v3;
  let v4;
  let v5;

  if (realVoiceBuffer?.channels?.[0]?.length && realVoiceBuffer.sampleRate) {
    const srcMono = realVoiceBuffer.channels[0];
    const sr = realVoiceBuffer.sampleRate;
    // narration-sample-1.mp3 の自然な5文節を切り出す
    v1 = scalePeak(sliceAndResampleMono(srcMono, sr, 0.0, 4.15, 48000), 0.72, false);
    v2L = scalePeak(sliceAndResampleMono(srcMono, sr, 5.2, 7.9, 44100), 0.68, false);
    // Stereo を再現するため右チャンネルはわずかに遅らせた/音量差付きの擬似ステレオにする
    v2R = new Float32Array(v2L.length);
    for (let i = 0; i < v2L.length; i += 1) {
      v2R[i] = (i >= 18 ? v2L[i - 18] : 0) * 0.94;
    }
    // 32bit float で 0dB を超えた（ピーク 1.32）実声
    v3 = scalePeak(sliceAndResampleMono(srcMono, sr, 8.05, 10.55, 48000), 1.32, false);
    // 過大入力でクリップ音割れした実声
    v4 = scalePeak(sliceAndResampleMono(srcMono, sr, 11.9, 16.4, 48000), 1.45, true);
    // 完全に納品基準を満たす正常な実声（48kHz / 24bit / Mono / -2.5dBTP付近）
    v5 = scalePeak(sliceAndResampleMono(srcMono, sr, 17.3, 18.8, 48000), 0.75, false);
  } else {
    // Nodeテスト等の音声未デコード時フォールバック
    v1 = synthesizeDemoVoice(48000, 1.8, 175, 0.65, false);
    v2L = synthesizeDemoVoice(44100, 1.9, 192, 0.62, false);
    v2R = synthesizeDemoVoice(44100, 1.9, 194, 0.58, false);
    v3 = synthesizeDemoVoice(48000, 1.7, 168, 1.26, false);
    v4 = synthesizeDemoVoice(48000, 1.8, 205, 1.05, true);
    v5 = synthesizeDemoVoice(48000, 2.0, 182, 0.68, false);
  }

  const buf1 = encodeWav([v1], 48000, 24);
  const buf2 = encodeWav([v2L, v2R], 44100, 16);
  const buf3 = encodeFloat32Wav([v3], 48000);
  const buf4 = encodeWav([v4], 48000, 24);
  const buf5 = encodeWav([v5], 48000, 24);

  return [
    { fileName: "ボイス＿案件_か\u3099行テスト.wav", arrayBuffer: buf1, sizeBytes: buf1.byteLength },
    { fileName: "take02_ステレオ44100.wav", arrayBuffer: buf2, sizeBytes: buf2.byteLength },
    { fileName: "take03_32bitfloat_過大.wav", arrayBuffer: buf3, sizeBytes: buf3.byteLength },
    { fileName: "take04_音割れ?テスト.wav", arrayBuffer: buf4, sizeBytes: buf4.byteLength },
    { fileName: "take05_正常収録.wav", arrayBuffer: buf5, sizeBytes: buf5.byteLength }
  ];
}

function writeAscii(view, offset, text) {
  for (let i = 0; i < text.length; i += 1) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}

function readAscii(view, offset, len) {
  let out = "";
  for (let i = 0; i < len; i += 1) {
    out += String.fromCharCode(view.getUint8(offset + i));
  }
  return out;
}

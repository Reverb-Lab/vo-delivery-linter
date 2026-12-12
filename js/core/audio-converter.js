// audio-converter.js — Nodeとブラウザ共通で動く純JSの音声リサンプル・モノラル化・-1.0dBTP安全天井つきWAV変換モジュール

/** 納品でよく使われる目標音声規格のプリセット定義 */
export const DELIVERY_SPECS = {
  "48k_24_mono": {
    id: "48k_24_mono",
    label: "48kHz / 24bit / Mono WAV",
    shortLabel: "48k / 24bit / Mono",
    sampleRate: 48000,
    bitDepth: 24,
    channels: 1,
    ext: "wav"
  },
  "48k_16_mono": {
    id: "48k_16_mono",
    label: "48kHz / 16bit / Mono WAV",
    shortLabel: "48k / 16bit / Mono",
    sampleRate: 48000,
    bitDepth: 16,
    channels: 1,
    ext: "wav"
  },
  "44k_16_mono": {
    id: "44k_16_mono",
    label: "44.1kHz / 16bit / Mono WAV",
    shortLabel: "44.1k / 16bit / Mono",
    sampleRate: 44100,
    bitDepth: 16,
    channels: 1,
    ext: "wav"
  }
};

/**
 * 振幅（波の高さ 0.0〜1.0）を dB（デシベル：音の大きさの対数目盛り）へ変換する。
 * amplitude: 振幅, floorDb: 無音時の下限値 → 戻り値: dB値
 */
export function ampToDb(amplitude, floorDb = -120) {
  if (!(amplitude > 0)) return floorDb;
  const db = 20 * Math.log10(amplitude);
  return db < floorDb ? floorDb : db;
}

/**
 * dB（デシベル）を振幅の倍率へ戻す。
 * db: デシベル値 → 戻り値: 倍率（例: -1dB は約 0.891）
 */
export function dbToAmp(db) {
  return Math.pow(10, db / 20);
}

/**
 * 複数チャンネル（ステレオ左右など）の配列を1本のモノラル配列へ平均化する。
 * 元の配列を書き換えないように必ず新しい Float32Array を返す。
 * channels: Float32Arrayの配列 → 戻り値: モノラル化された Float32Array
 */
export function mixToMono(channels) {
  if (!channels || channels.length === 0) return new Float32Array(0);
  if (channels.length === 1) return new Float32Array(channels[0]);

  const length = channels[0].length;
  const mono = new Float32Array(length);
  const scale = 1 / channels.length;

  // 左右の音を均等に足して割り、ステレオ片側寄りや位相差を1本の真ん中の声にまとめる
  for (let i = 0; i < length; i += 1) {
    let sum = 0;
    for (let ch = 0; ch < channels.length; ch += 1) {
      sum += channels[ch][i];
    }
    mono[i] = sum * scale;
  }
  return mono;
}

/**
 * 4倍オーバーサンプリング補間（デジタルの点と点の間に潜む見えない飛び出しまで調べる手法）でTrue Peak(dBTP)と音割れ数を測る。
 * channels: Float32Arrayの配列, sampleRate: サンプルレート(Hz) → 戻り値: { truePeakDb, maxAbs, clipCount, clipTimes }
 */
export function measureTruePeak(channels, sampleRate) {
  let maxPeak = 0;
  let clipCount = 0;
  const clipTimes = [];
  let lastClipTime = -1;

  for (let ch = 0; ch < channels.length; ch += 1) {
    const arr = channels[ch];
    const len = arr.length;
    for (let i = 0; i < len; i += 1) {
      const s0 = arr[Math.max(0, i - 1)];
      const s1 = arr[i];
      const s2 = arr[Math.min(len - 1, i + 1)];
      const s3 = arr[Math.min(len - 1, i + 2)];

      const abs1 = Math.abs(s1);
      if (abs1 > maxPeak) maxPeak = abs1;

      // 0dBFS直前（0.99以上）または32bit floatの0dB超過(>1.0)をクリップ候補として数える
      if (abs1 >= 0.99) {
        clipCount += 1;
        const t = i / sampleRate;
        if (lastClipTime < 0 || t - lastClipTime > 0.25) {
          clipTimes.push(Number(t.toFixed(2)));
          lastClipTime = t;
        }
      }

      // 点と点の間を3次曲線（Catmull-Rom補間）で3分割してピークの飛び出しを検査する
      if (i + 1 < len) {
        for (let step = 1; step <= 3; step += 1) {
          const t = step * 0.25;
          const t2 = t * t;
          const t3 = t2 * t;
          const interp =
            0.5 *
            (2 * s1 +
              (-s0 + s2) * t +
              (2 * s0 - 5 * s1 + 4 * s2 - s3) * t2 +
              (-s0 + 3 * s1 - 3 * s2 + s3) * t3);
          const absInterp = Math.abs(interp);
          if (absInterp > maxPeak) maxPeak = absInterp;
        }
      }
    }
  }

  return {
    truePeakDb: Number(ampToDb(maxPeak, -120).toFixed(2)),
    maxAbs: maxPeak,
    clipCount,
    clipTimes: clipTimes.slice(0, 12)
  };
}

/**
 * 2次ローパスフィルタ（指定した高さより上の音だけを滑らかに落とすふるい）を適用する。
 * 主に高い周波数から低い周波数へ変換（ダウンサンプリング）するときの折り返しノイズを防ぐ。
 * samples: Float32Array, sampleRate: 元のHz, cutoffHz: 境界周波数 → 戻り値: Float32Array
 */
function applyLowpassForDownsample(samples, sampleRate, cutoffHz) {
  const safeFreq = Math.max(100, Math.min(cutoffHz, sampleRate * 0.48));
  const w0 = (2 * Math.PI * safeFreq) / sampleRate;
  const cosW0 = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * Math.SQRT1_2);
  const a0 = 1 + alpha;

  const b0 = ((1 - cosW0) / 2) / a0;
  const b1 = (1 - cosW0) / a0;
  const b2 = b0;
  const a1 = (-2 * cosW0) / a0;
  const a2 = (1 - alpha) / a0;

  const out = new Float32Array(samples.length);
  let z1 = 0;
  let z2 = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const x = samples[i];
    const y = b0 * x + z1;
    z1 = b1 * x - a1 * y + z2;
    z2 = b2 * x - a2 * y;
    out[i] = y;
  }
  return out;
}

/**
 * 音声のサンプルレート（1秒あたりの細かさ）を純JSの線形補間または3次補間で変換する。
 * samples: 入力波形, srcRate: 元のHz, dstRate: 目標Hz, method: 'cubic' | 'linear' → 戻り値: 変換後 Float32Array
 */
export function resampleChannel(samples, srcRate, dstRate, method = "cubic") {
  if (!samples || samples.length === 0) return new Float32Array(0);
  if (srcRate === dstRate) return new Float32Array(samples);

  // 音の間引き（例: 48kHz→44.1kHz や 96kHz→48kHz）の前には、高い高音による金属的な折り返しを防ぐため軽くふるいにかける
  const source = dstRate < srcRate
    ? applyLowpassForDownsample(samples, srcRate, dstRate * 0.45)
    : samples;

  const ratio = srcRate / dstRate;
  const outLength = Math.max(1, Math.round(source.length * (dstRate / srcRate)));
  const out = new Float32Array(outLength);
  const srcLast = source.length - 1;

  if (method === "linear") {
    // 2つの点の間をまっすぐな線で結んで新しい位置の音を計算する（高速）
    for (let i = 0; i < outLength; i += 1) {
      const pos = i * ratio;
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const s1 = source[Math.min(srcLast, idx)];
      const s2 = source[Math.min(srcLast, idx + 1)];
      out[i] = s1 + (s2 - s1) * frac;
    }
    return out;
  }

  // 4つの点をなめらかな3次曲線（Catmull-Rom補間）でつなぎ、声の輪郭を保ったまま変換する
  for (let i = 0; i < outLength; i += 1) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const t = pos - idx;
    const s0 = source[Math.max(0, idx - 1)];
    const s1 = source[Math.min(srcLast, idx)];
    const s2 = source[Math.min(srcLast, idx + 1)];
    const s3 = source[Math.min(srcLast, idx + 2)];

    const t2 = t * t;
    const t3 = t2 * t;
    out[i] = 0.5 * (
      2 * s1 +
      (-s0 + s2) * t +
      (2 * s0 - 5 * s1 + 4 * s2 - s3) * t2 +
      (-s0 + 3 * s1 - 3 * s2 + s3) * t3
    );
  }
  return out;
}

/**
 * 0dBを超えた過大音（32bit floatなど）を自然な音量へ下げつつ、-1.0 dBTP のソフト安全天井で音割れを防ぐ。
 * samples: モノラル波形, sampleRate: Hz, ceilingDb: 天井(-1.0推奨) → 戻り値: { samples, gainAppliedDb }
 */
export function applySafetyCeiling(samples, sampleRate, ceilingDb = -1.0) {
  const ceilingAmp = dbToAmp(ceilingDb);
  const beforePeak = measureTruePeak([samples], sampleRate);
  const out = new Float32Array(samples.length);

  // 32bit floatの0dB超過や天井超えがある場合、まずは波形全体のバランスを崩さずに縮小（ヘッドルーム確保）する
  let linearScale = 1;
  if (beforePeak.maxAbs > ceilingAmp) {
    linearScale = (ceilingAmp * 0.992) / beforePeak.maxAbs;
  }

  const kneeStart = ceilingAmp * 0.92;
  const kneeHeadroom = ceilingAmp - kneeStart;

  // 天井（-1.0 dBTP）直前の領域だけをtanh（双曲線正接：角を丸くするなめらかな曲線）で優しく丸める
  for (let i = 0; i < samples.length; i += 1) {
    const v = samples[i] * linearScale;
    const absV = Math.abs(v);
    if (absV <= kneeStart || kneeHeadroom <= 0) {
      out[i] = v;
    } else {
      const sign = v < 0 ? -1 : 1;
      const excess = (absV - kneeStart) / kneeHeadroom;
      out[i] = sign * (kneeStart + kneeHeadroom * Math.tanh(excess));
    }
  }

  // 4倍オーバーサンプリングの点間山（True Peak）がそれでもわずかに天井を越えた場合は最終微調整する
  const verify = measureTruePeak([out], sampleRate);
  if (verify.maxAbs > ceilingAmp) {
    const trim = (ceilingAmp * 0.998) / verify.maxAbs;
    for (let i = 0; i < out.length; i += 1) {
      out[i] *= trim;
    }
    linearScale *= trim;
  }

  return {
    samples: out,
    gainAppliedDb: Number(ampToDb(linearScale, -120).toFixed(2))
  };
}

/**
 * 波形配列を標準の 16bit / 24bit 非圧縮 PCM WAV バイナリへ組み立てる。
 * channels: Float32Arrayの配列, sampleRate: Hz, bitDepth: 16 または 24 → 戻り値: ArrayBuffer
 */
export function encodeWav(channels, sampleRate, bitDepth = 24) {
  const numChannels = channels.length;
  const numFrames = channels[0].length;
  const bytesPerSample = bitDepth === 24 ? 3 : 2;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = numFrames * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  // DataView（バイナリの生データを整数や小数として読み書きする虫眼鏡）で先頭44バイトのWAV名札を書く
  const view = new DataView(buffer);

  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);
  writeAscii(view, 36, "data");
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < numFrames; i += 1) {
    for (let ch = 0; ch < numChannels; ch += 1) {
      const clamped = Math.max(-1, Math.min(1, channels[ch][i]));
      if (bitDepth === 24) {
        const val = clamped < 0 ? Math.round(clamped * 8388608) : Math.round(clamped * 8388607);
        const signed = Math.max(-8388608, Math.min(8388607, val));
        view.setUint8(offset, signed & 0xff);
        view.setUint8(offset + 1, (signed >> 8) & 0xff);
        view.setUint8(offset + 2, (signed >> 16) & 0xff);
        offset += 3;
      } else {
        const val = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
        view.setInt16(offset, Math.max(-32768, Math.min(32767, val)), true);
        offset += 2;
      }
    }
  }
  return buffer;
}

/**
 * WAVファイル全体のバイト列を解析して波形配列へ戻す（8/16/24/32bit float・拡張WAV対応）。
 * arrayBuffer: WAVバイナリ → 戻り値: { sampleRate, bitDepth, audioFormat, isFloat, numChannels, channels }
 */
export function decodeWav(arrayBuffer) {
  const view = new DataView(arrayBuffer);
  if (view.byteLength < 44 || readAscii(view, 0, 4) !== "RIFF" || readAscii(view, 8, 4) !== "WAVE") {
    throw new Error("有効なWAVファイルではありません。");
  }

  let offset = 12;
  let audioFormat = 1;
  let numChannels = 1;
  let sampleRate = 48000;
  let bitDepth = 16;
  let isFloat = false;
  let dataOffset = -1;
  let dataSize = 0;

  while (offset + 8 <= view.byteLength) {
    const id = readAscii(view, offset, 4);
    const size = view.getUint32(offset + 4, true);
    const bodyStart = offset + 8;

    if (id === "fmt " && size >= 16) {
      audioFormat = view.getUint16(bodyStart, true);
      numChannels = view.getUint16(bodyStart + 2, true);
      sampleRate = view.getUint32(bodyStart + 4, true);
      bitDepth = view.getUint16(bodyStart + 14, true);
      // DAWが書き出す WAVE_FORMAT_EXTENSIBLE (0xFFFE) の場合は内部のSubFormatコードを見る
      if (audioFormat === 0xFFFE && size >= 40) {
        const subFormat = view.getUint16(bodyStart + 24, true);
        audioFormat = subFormat;
      }
      isFloat = audioFormat === 3;
    } else if (id === "data") {
      dataOffset = bodyStart;
      dataSize = size;
      break;
    }
    offset = bodyStart + size + (size % 2);
  }

  if (dataOffset < 0 || (audioFormat !== 1 && audioFormat !== 3)) {
    throw new Error("非対応のWAV形式です（標準PCMまたは32bit float WAVをご利用ください）。");
  }

  const bytesPerSample = Math.max(1, bitDepth / 8);
  const availBytes = Math.max(0, Math.min(dataSize, view.byteLength - dataOffset));
  const numFrames = Math.floor(availBytes / (Math.max(1, numChannels) * bytesPerSample));
  const channels = Array.from({ length: numChannels }, () => new Float32Array(numFrames));

  let pos = dataOffset;
  for (let i = 0; i < numFrames; i += 1) {
    for (let ch = 0; ch < numChannels; ch += 1) {
      let sample = 0;
      if (isFloat && bitDepth === 32) {
        sample = view.getFloat32(pos, true);
      } else if (bitDepth === 32) {
        sample = view.getInt32(pos, true) / 2147483648;
      } else if (bitDepth === 24) {
        const b0 = view.getUint8(pos);
        const b1 = view.getUint8(pos + 1);
        const b2 = view.getUint8(pos + 2);
        let raw = b0 | (b1 << 8) | (b2 << 16);
        if (raw & 0x800000) raw |= ~0xffffff;
        sample = raw / 8388608;
      } else if (bitDepth === 16) {
        sample = view.getInt16(pos, true) / 32768;
      } else if (bitDepth === 8) {
        sample = (view.getUint8(pos) - 128) / 128;
      }
      channels[ch][i] = sample;
      pos += bytesPerSample;
    }
  }

  return { sampleRate, bitDepth, audioFormat, isFloat, numChannels, channels };
}

/**
 * 音声波形を指定した納品規格（48kHz/24bit/Mono等）へ一括変換し、安全天井 -1.0dBTP 付きのWAVバイナリを返す。
 * channels: 元のFloat32Array配列, srcSampleRate: 元のHz, targetSpecId: 規格IDまたは規格オブジェクト, options: { resampleMethod?: 'cubic'|'linear', ceilingDb?: number } → 戻り値: 変換結果オブジェクト
 */
export function convertAudioToDeliverySpec(channels, srcSampleRate, targetSpecId = "48k_24_mono", options = {}) {
  const spec = typeof targetSpecId === "string"
    ? (DELIVERY_SPECS[targetSpecId] || DELIVERY_SPECS["48k_24_mono"])
    : targetSpecId;
  const method = options.resampleMethod === "linear" ? "linear" : "cubic";
  const ceilingDb = typeof options.ceilingDb === "number" ? options.ceilingDb : -1.0;

  const beforePeak = measureTruePeak(channels, srcSampleRate);
  // 1. ステレオ等をモノラル1本へまとめる
  const mono = mixToMono(channels);
  // 2. サンプルレートを目標周波数へ変換する
  const resampled = resampleChannel(mono, srcSampleRate, spec.sampleRate, method);
  // 3. -1.0 dBTP ソフト安全天井を通して音割れと0dB超えを防ぐ
  const ceilingResult = applySafetyCeiling(resampled, spec.sampleRate, ceilingDb);
  const afterPeak = measureTruePeak([ceilingResult.samples], spec.sampleRate);
  // 4. 目標のbit深度でPCM WAVバイナリを生成する
  const wavBuffer = encodeWav([ceilingResult.samples], spec.sampleRate, spec.bitDepth);

  return {
    buffer: wavBuffer,
    channels: [ceilingResult.samples],
    sampleRate: spec.sampleRate,
    bitDepth: spec.bitDepth,
    numChannels: 1,
    durationSec: Number((ceilingResult.samples.length / spec.sampleRate).toFixed(3)),
    beforePeakDb: beforePeak.truePeakDb,
    afterPeakDb: afterPeak.truePeakDb,
    gainAdjustedDb: ceilingResult.gainAppliedDb,
    spec
  };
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

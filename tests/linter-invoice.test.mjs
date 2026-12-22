// linter-invoice.test.mjs — vo-delivery-linter のNFD検出・WAV変換・ZIP構造(python3 -m zipfile -t)・源泉/インボイス計算・XSS対策を検証するテストスイート

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

import {
  DELIVERY_SPECS,
  convertAudioToDeliverySpec,
  decodeWav,
  encodeWav,
  measureTruePeak
} from "../js/core/audio-converter.js";
import {
  MAX_FILE_BYTES,
  MAX_FILE_COUNT,
  generateDemoDeliveryFiles,
  inspectAudioFile,
  parseWavHeader,
  validateUploadBatch
} from "../js/core/audio-inspector.js";
import {
  buildRenamedFileList,
  detectNfdDecomposition,
  lintFileName,
  normalizeFileName
} from "../js/core/filename-linter.js";
import {
  buildExemptFourPlans,
  calcWithholdingTax,
  calculateInvoiceTotals,
  checkQualifiedInvoiceItems,
  formatVoiLogSummary,
  normalizeAndValidateTNumber,
  solveBaseForTargetTakeHome
} from "../js/core/invoice-calc.js";
import { buildStoreZip, computeCrc32 } from "../js/core/zip-writer.js";

test("NFD濁点分解・Windows禁則文字・全角空白を正確に検出しNFC安全名へ修正できる", () => {
  const nfdName = "ボイス＿案件_か\u3099行テスト.wav";
  const nfdCheck = detectNfdDecomposition(nfdName);
  assert.equal(nfdCheck.hasNfd, true);
  assert.ok(nfdCheck.samples.length >= 1);

  const linted = lintFileName(nfdName);
  assert.equal(linted.level, "danger");
  assert.equal(linted.hasNfd, true);
  assert.equal(linted.hasFullwidthSpace, true);
  assert.equal(linted.fixedSafeName, "ボイス_案件_が行テスト.wav");
  assert.equal(linted.fixedSafeName, linted.fixedSafeName.normalize("NFC"));

  const prohibited = lintFileName("take04_音割れ?テスト.WAV");
  assert.equal(prohibited.level, "danger");
  assert.equal(prohibited.hasProhibitedChars, true);
  assert.equal(normalizeFileName("take04_音割れ?テスト.WAV"), "take04_音割れ_テスト.wav");
});

test("推奨リネームリストが重複衝突なしでNFC統一された連番ファイル名を生成する", () => {
  const renamed = buildRenamedFileList(
    ["ボイス＿案件_か\u3099行テスト.wav", "take02_ステレオ44100.wav", "take03.wav"],
    {
      templateId: "project_actor_date_seq",
      projectName: "新作ゲームPV?",
      actorName: "立花\u3000律",
      dateStr: "20261212",
      startIndex: 1,
      digits: 2,
      targetExt: "wav"
    }
  );
  assert.equal(renamed.length, 3);
  assert.equal(renamed[0].outputName, "新作ゲームPV_立花_律_20261212_01.wav");
  assert.equal(renamed[1].outputName, "新作ゲームPV_立花_律_20261212_02.wav");
  assert.equal(renamed[2].outputName, "新作ゲームPV_立花_律_20261212_03.wav");

  // 同一ファイル名になりうる v1 テンプレートでも複数本なら自動連番で衝突回避されること
  const v1List = buildRenamedFileList(["a.wav", "b.wav"], {
    templateId: "project_actor_v1_mp3",
    projectName: "企業VP",
    actorName: "律",
    targetExt: "wav"
  });
  assert.notEqual(v1List[0].outputName, v1List[1].outputName);
});

test("デモ納品5本の合成生成とWAVヘッダ全検査が期待どおりの特徴を検出する", () => {
  const demo = generateDemoDeliveryFiles();
  assert.equal(demo.length, 5);

  const results = demo.map((f) => inspectAudioFile({
    fileName: f.fileName,
    sizeBytes: f.sizeBytes,
    arrayBuffer: f.arrayBuffer,
    targetSpecId: "48k_24_mono"
  }));

  // ① NFD濁点分解名
  assert.equal(results[0].nameLint.hasNfd, true);
  assert.equal(results[0].level, "danger");

  // ② Stereo / 44.1kHz 混入
  assert.equal(results[1].sampleRate, 44100);
  assert.equal(results[1].numChannels, 2);
  assert.equal(results[1].level, "danger");

  // ③ 32bit float 過大
  assert.equal(results[2].isFloat, true);
  assert.equal(results[2].bitDepth, 32);
  assert.ok(results[2].truePeakDb > 0, `32bit float過大のピークが0dB超でない: ${results[2].truePeakDb}`);
  assert.equal(results[2].level, "danger");

  // ④ 音割れ + 禁則文字 ? 混入
  assert.ok(results[3].clipCount > 0);
  assert.equal(results[3].nameLint.hasProhibitedChars, true);
  assert.equal(results[3].level, "danger");

  // ⑤ 正常 48k / 24bit / Mono
  assert.equal(results[4].sampleRate, 48000);
  assert.equal(results[4].bitDepth, 24);
  assert.equal(results[4].numChannels, 1);
  assert.equal(results[4].level, "ok");

  // ヘッダ解析関数単体でも尺やチャンクが取得できること
  const hdr = parseWavHeader(demo[4].arrayBuffer);
  assert.ok(hdr.durationSec > 1.5 && hdr.chunks.includes("fmt ") && hdr.chunks.includes("data"));
});

test("MP3等圧縮音源検査とアップロード上限ガード（50MB/200MB/50本）が仕様通りに動く", () => {
  const fakeMp3 = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00]).buffer; // "ID3"
  const mp3Res = inspectAudioFile({
    fileName: "preview_voice.mp3",
    sizeBytes: fakeMp3.byteLength,
    arrayBuffer: fakeMp3,
    decodedAudio: { sampleRate: 44100, channels: [new Float32Array(4410)] }
  });
  assert.equal(mp3Res.bitDepthSupported, false);
  assert.ok(mp3Res.issues.some((i) => i.message.includes("詳細bit深度非対応")));

  const tooBig = [{ name: "huge.wav", size: MAX_FILE_BYTES + 1, type: "audio/wav" }];
  const bigRes = validateUploadBatch(tooBig, 0, 0);
  assert.equal(bigRes.accepted.length, 0);
  assert.equal(bigRes.rejected.length, 1);

  const manyFiles = Array.from({ length: MAX_FILE_COUNT + 3 }, (_, idx) => ({
    name: `take_${idx}.wav`,
    size: 1024,
    type: "audio/wav"
  }));
  const countRes = validateUploadBatch(manyFiles, 0, 0);
  assert.equal(countRes.accepted.length, MAX_FILE_COUNT);
  assert.equal(countRes.rejected.length, 3);
});

test("Stereo/44.1kHzおよび32bit float過大音源を48kHz/24bit/Monoかつ-1.0dBTP安全天井へ変換できる", () => {
  const demo = generateDemoDeliveryFiles();

  // ② Stereo 44.1kHz -> 48kHz 24bit Mono
  const d2 = decodeWav(demo[1].arrayBuffer);
  const conv2 = convertAudioToDeliverySpec(d2.channels, d2.sampleRate, "48k_24_mono");
  const check2 = decodeWav(conv2.buffer);
  assert.equal(check2.sampleRate, 48000);
  assert.equal(check2.bitDepth, 24);
  assert.equal(check2.numChannels, 1);
  assert.ok(conv2.afterPeakDb <= -0.95, `変換後TruePeakが天井超過: ${conv2.afterPeakDb}`);

  // ③ 32bit float過大 (+1.8dBTP超) -> 48kHz 24bit Mono (-1.0dBTP安全天井)
  const d3 = decodeWav(demo[2].arrayBuffer);
  const conv3 = convertAudioToDeliverySpec(d3.channels, d3.sampleRate, DELIVERY_SPECS["48k_24_mono"]);
  const check3 = decodeWav(conv3.buffer);
  assert.equal(check3.sampleRate, 48000);
  assert.equal(check3.bitDepth, 24);
  assert.equal(check3.isFloat, false);
  const peak3 = measureTruePeak(check3.channels, check3.sampleRate);
  assert.ok(peak3.truePeakDb <= -0.95, `32bit float変換後ピーク超過: ${peak3.truePeakDb}`);
  assert.equal(peak3.clipCount, 0);

  // 44.1kHz / 16bit / Mono 変換も正確であること
  const conv44 = convertAudioToDeliverySpec(d3.channels, d3.sampleRate, "44k_16_mono", { resampleMethod: "linear" });
  const check44 = decodeWav(conv44.buffer);
  assert.equal(check44.sampleRate, 44100);
  assert.equal(check44.bitDepth, 16);
  assert.equal(check44.numChannels, 1);
});

test("純JS Store ZIPがCRC-32・UTF-8フラグ0x0800を含み、python3 -m zipfile -t を通過し日本語名を復元できる", () => {
  // 標準CRC-32テストベクタ: "123456789" -> 0xCBF43926
  const vec = new TextEncoder().encode("123456789");
  assert.equal(computeCrc32(vec), 0xcbf43926);

  const demo = generateDemoDeliveryFiles();
  const entries = [
    { name: "新作ゲームPV_立花律_20261212_01_が行テスト.wav", data: demo[0].arrayBuffer },
    { name: "新作ゲームPV_立花律_20261212_02_ステレオ修正済.wav", data: demo[1].arrayBuffer }
  ];
  const zipBytes = buildStoreZip(entries);

  // Local Header と Central Directory に UTF-8 フラグ 0x0800 が設定されているかバイナリ検査
  const view = new DataView(zipBytes.buffer);
  assert.equal(view.getUint32(0, true), 0x04034b50);
  assert.equal(view.getUint16(6, true) & 0x0800, 0x0800);

  // 一時ファイルへ書き出し python3 -m zipfile -t で標準仕様整合性を検証する
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vdl-zip-"));
  const zipPath = path.join(tmpDir, "delivery_test.zip");
  try {
    fs.writeFileSync(zipPath, zipBytes);
    execFileSync("python3", ["-m", "zipfile", "-t", zipPath], { stdio: "pipe" });

    // Python zipfile で格納ファイル名とフラグを直接読み取って日本語文字化けゼロを確認
    const pyCheck = execFileSync(
      "python3",
      [
        "-c",
        "import zipfile, json, sys; z = zipfile.ZipFile(sys.argv[1]); print(json.dumps([(i.filename, bool(i.flag_bits & 0x800)) for i in z.infolist()], ensure_ascii=False))",
        zipPath
      ],
      { encoding: "utf-8" }
    );
    const parsed = JSON.parse(pyCheck);
    assert.deepEqual(parsed, [
      ["新作ゲームPV_立花律_20261212_01_が行テスト.wav", true],
      ["新作ゲームPV_立花律_20261212_02_ステレオ修正済.wav", true]
    ]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("源泉徴収（10.21% / 100万円超20.42%）と税抜区分記載の手取り差額が正確に計算される", () => {
  // 100万円以下：100,000円 -> floor(100,000 * 0.1021) = 10,210円
  assert.equal(calcWithholdingTax(100_000), 10_210);
  // ちょうど100万円：102,100円
  assert.equal(calcWithholdingTax(1_000_000), 102_100);
  // 100万円超（1,500,000円）：floor(500,000 * 0.2042 + 102,100) = 204,200円
  assert.equal(calcWithholdingTax(1_500_000), 204_200);

  // 税抜区分記載あり vs 税込一式で計算された場合の差額
  const totals = calculateInvoiceTotals({
    items: [{ description: "ナレーション収録", quantity: 1, unit: "式", unitPrice: 100_000 }],
    taxRatePct: 10,
    withholdingEnabled: true,
    separateTaxBase: true
  });
  assert.equal(totals.subtotalExclTax, 100_000);
  assert.equal(totals.taxAmount, 10_000);
  assert.equal(totals.totalInclTax, 110_000);
  assert.equal(totals.withholdingOnExcl, 10_210);
  assert.equal(totals.withholdingOnIncl, 11_231); // floor(110,000 * 0.1021) = 11,231
  assert.equal(totals.takeHome, 99_790);
  assert.equal(totals.separateTaxSaving, 1_021);
});

test("2026年10月経過措置70%控除の4案比較・目標手取り逆算・T番号検証・6項目チェックが正確である", () => {
  const plans = buildExemptFourPlans({
    baseAmount: 100_000,
    taxRatePct: 10,
    withholdingEnabled: true,
    separateTaxBase: true,
    targetTakeHome: 100_000
  });
  assert.equal(plans.length, 4);

  // ① 10%そのまま：発注者実質負担(70%控除後) = 110,000 - 7,000 = 103,000 (+3%)
  assert.equal(plans[0].subtotalExclTax, 100_000);
  assert.equal(plans[0].buyerNetCostWith70, 103_000);

  // ② 折半(-1.5%)：本体 98,500 / 税 9,850
  assert.equal(plans[1].subtotalExclTax, 98_500);
  assert.equal(plans[1].taxAmount, 9_850);

  // ③ 負担増調整(-3.0%)：本体 97,000 / 税 9,700 / 発注者実質負担 99,910
  assert.equal(plans[2].subtotalExclTax, 97_000);
  assert.equal(plans[2].buyerNetCostWith70, 99_910);

  // ④ 目標手取り 100,000円からの逆算：100,210 -> 税10,021 -> 税込110,231 - 源泉10,231 = 100,000ちょうど
  assert.equal(plans[3].subtotalExclTax, 100_210);
  assert.equal(plans[3].takeHome, 100_000);

  // 8%税率や0%非課税でも目標手取りを達成できる最小本体額が返ること
  const base8 = solveBaseForTargetTakeHome(50_000, { taxRatePct: 8, withholdingEnabled: true, separateTaxBase: true });
  const check8 = calculateInvoiceTotals({ rawBaseOverride: base8, taxRatePct: 8, withholdingEnabled: true, separateTaxBase: true });
  assert.ok(check8.takeHome >= 50_000);

  // T+13桁検証（全角補正含む）と必須6項目チェック
  assert.equal(normalizeAndValidateTNumber("Ｔ1234567890123").isValid, true);
  assert.equal(normalizeAndValidateTNumber("T12345").isValid, false);

  const req6 = checkQualifiedInvoiceItems({
    invoiceStatus: "qualified",
    registrationNumber: "T1234567890123",
    issuerName: "立花律",
    issueDate: "2026-12-12",
    clientName: "株式会社テスト",
    taxRatePct: 10,
    items: [{ description: "音声納品", quantity: 5 }]
  });
  assert.equal(req6.every((r) => r.ok), true);
});

test("ぼいログ連携用1行サマリーが住所・口座・T番号等の個人情報を一切含まない", () => {
  const totals = calculateInvoiceTotals({
    items: [{ description: "納品", quantity: 5, unit: "本", unitPrice: 2000 }],
    taxRatePct: 10,
    withholdingEnabled: true,
    separateTaxBase: true
  });

  const summary = formatVoiLogSummary({
    deliveryDate: "2026-12-12",
    subject: "新作ゲームPV 音声収録・納品分",
    fileCount: 5,
    totalDurationSec: 10,
    totals,
    invoiceStatus: "exempt",
    // 仮にPIIフィールドが混在したオブジェクトを渡しても出力に漏れないこと
    issuerName: "秘密の本名",
    issuerAddress: "東京都渋谷区秘密町1-2-3",
    bankInfo: "秘密銀行 9999999",
    registrationNumber: "T9876543210987"
  });

  assert.ok(summary.includes("2026-12-12"));
  assert.ok(summary.includes("5本 / 0:10"));
  assert.ok(summary.includes("手取り ¥9,979"));
  assert.equal(summary.includes("秘密の本名"), false);
  assert.equal(summary.includes("渋谷区"), false);
  assert.equal(summary.includes("9999999"), false);
  assert.equal(summary.includes("T9876543210987"), false);
  assert.equal(summary.includes("\n"), false);
});

test("静的セキュリティ監査：innerHTML / outerHTML / eval の使用がゼロでありCSPが準拠している", () => {
  const rootDir = path.resolve(import.meta.dirname, "..");
  const filesToScan = [
    "index.html",
    "js/app.js",
    "js/theme-boot.js",
    "js/ui/interactions.js",
    "js/core/audio-inspector.js",
    "js/core/audio-converter.js",
    "js/core/filename-linter.js",
    "js/core/zip-writer.js",
    "js/core/invoice-calc.js"
  ];

  for (const rel of filesToScan) {
    const content = fs.readFileSync(path.join(rootDir, rel), "utf-8");
    assert.equal(/\.(innerHTML|outerHTML)\b/.test(content), false, `${rel} に innerHTML/outerHTML が含まれています`);
    assert.equal(/\beval\s*\(/.test(content), false, `${rel} に eval() が含まれています`);
    assert.equal(/\bnew\s+Function\b/.test(content), false, `${rel} に new Function が含まれています`);
  }

  const html = fs.readFileSync(path.join(rootDir, "index.html"), "utf-8");
  const css = fs.readFileSync(path.join(rootDir, "css/interactions.css"), "utf-8");
  const appJs = fs.readFileSync(path.join(rootDir, "js/app.js"), "utf-8");
  const readme = fs.readFileSync(path.join(rootDir, "README.md"), "utf-8");
  const unifiedNotice = "録音データや音声は外部送信されないので安心して使えます。";

  assert.ok(html.includes("ぼいシメ"), "日本語タイトル ぼいシメ がありません");
  assert.ok(html.includes("inv-watermark"), "請求書透かし要素 .inv-watermark がありません");
  assert.ok(html.includes("Reverb Lab"), "請求書透かしテキスト Reverb Lab がありません");
  assert.ok(html.includes("透かしなしはぼいログで"), "ぼいログ案内リンク文言がありません");
  assert.ok(css.includes(".inv-watermark"), "CSS に .inv-watermark がありません");
  assert.ok(css.includes("print-color-adjust: exact"), "印刷時の透かし色保持指定がありません");
  assert.ok(html.includes("connect-src 'self'"), "CSP に connect-src 'self' がありません");

  // CSP の許可ドメインをホワイトリストで厳密検証する（訪問者数計測用の Cloudflare Web Analytics のみ許可）
  const cspMatch = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/);
  assert.ok(cspMatch, "Content-Security-Policy の meta タグが見つかりません");
  const directives = new Map(
    cspMatch[1]
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const [name, ...values] = part.split(/\s+/);
        return [name, values];
      })
  );
  assert.deepEqual(directives.get("default-src"), ["'self'"], "default-src が 'self' のみになっていません");
  assert.deepEqual(
    directives.get("script-src"),
    ["'self'", "https://static.cloudflareinsights.com"],
    "script-src に許可外ドメインが含まれています"
  );
  assert.deepEqual(
    directives.get("connect-src"),
    ["'self'", "https://cloudflareinsights.com"],
    "connect-src に許可外ドメインが含まれています"
  );
  assert.deepEqual(directives.get("object-src"), ["'none'"], "object-src が 'none' になっていません");
  assert.deepEqual(directives.get("base-uri"), ["'self'"], "base-uri が 'self' になっていません");
  assert.deepEqual(directives.get("form-action"), ["'none'"], "form-action が 'none' になっていません");

  // 統一表記と360px幅対応クラスの存在を確認し、旧表記の混在を防ぐ
  assert.ok(html.includes(unifiedNotice), "index.html に統一プライバシー表記がありません");
  assert.ok(appJs.includes(unifiedNotice), "js/app.js に統一プライバシー表記がありません");
  assert.ok(readme.includes(unifiedNotice), "README.md に統一プライバシー表記がありません");
  assert.equal(html.includes("外部送信ゼロ"), false, "index.html に旧表記『外部送信ゼロ』が残っています");
  assert.equal(appJs.includes("外部送信ゼロ"), false, "js/app.js に旧表記『外部送信ゼロ』が残っています");
  assert.ok(css.includes(".privacy-pill-text"), "CSS に .privacy-pill-text の折り返し調整がありません");

  assert.ok(!html.includes('href="/css/'), "先頭スラッシュ付きパスが残っています");
  assert.ok(!html.includes('src="/js/'), "先頭スラッシュ付きパスが残っています");
});

test("同梱の実声デモファイル assets/demo-voice.mp3 が存在し、実声バッファ渡しの5本生成と検査が通る", () => {
  const rootDir = path.resolve(import.meta.dirname, "..");
  const mp3Path = path.join(rootDir, "assets/demo-voice.mp3");
  assert.ok(fs.existsSync(mp3Path), "assets/demo-voice.mp3 が見つかりません");
  assert.ok(fs.statSync(mp3Path).size > 100_000, "demo-voice.mp3 のサイズが小さすぎます");

  // 実声長（19秒分）に相当する配列で5文節切り出し＆5規格変換の動作を検証
  const sr = 48000;
  const mockVoice = new Float32Array(sr * 19);
  for (let i = 0; i < mockVoice.length; i += 1) {
    mockVoice[i] = 0.5 * Math.sin((2 * Math.PI * 165 * i) / sr);
  }
  const files = generateDemoDeliveryFiles({ sampleRate: sr, channels: [mockVoice] });
  assert.equal(files.length, 5);
  const inspected = files.map((f) => inspectAudioFile({
    fileName: f.fileName,
    sizeBytes: f.sizeBytes,
    arrayBuffer: f.arrayBuffer,
    targetSpecId: "48k_24_mono"
  }));
  assert.equal(inspected[0].nameLint.hasNfd, true);
  assert.equal(inspected[1].numChannels, 2);
  assert.equal(inspected[2].isFloat, true);
  assert.ok(inspected[3].clipCount > 0);
  assert.equal(inspected[4].level, "ok");
});

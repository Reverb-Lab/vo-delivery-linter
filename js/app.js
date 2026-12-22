// app.js — vo-delivery-linter の音声検査・一括変換・見比べリネームZIP・請求書作成・A4出力を統括するメインモジュール

import {
  DELIVERY_SPECS,
  convertAudioToDeliverySpec
} from "./core/audio-converter.js";
import {
  generateDemoDeliveryFiles,
  inspectAudioFile,
  reevaluateInspectedFiles,
  validateUploadBatch
} from "./core/audio-inspector.js";
import {
  RECOMMENDED_PATTERNS,
  buildRenamedFileList,
  formatTodayYmd,
  normalizeFileName
} from "./core/filename-linter.js";
import {
  LEGAL_DISCLAIMERS,
  buildExemptFourPlans,
  calculateInvoiceTotals,
  checkQualifiedInvoiceItems,
  formatDurationLabel,
  formatVoiLogSummary,
  normalizeAndValidateTNumber
} from "./core/invoice-calc.js";
import { buildStoreZip } from "./core/zip-writer.js";
import {
  initElasticSliders,
  initInfoTooltips,
  initMagneticAndTilt,
  initSpringSegmented,
  showToast
} from "./ui/interactions.js";

/** localStorage 保存用のキー（発行元個人情報はユーザー明示チェック時のみ保存・デフォルトOFF） */
const STORAGE_THEME_KEY = "vdl_theme_mode";
const STORAGE_PII_OPTIN_KEY = "vdl_save_profile_optin";
const STORAGE_PII_DATA_KEY = "vdl_issuer_profile";

/** 今日の日付（YYYY-MM-DD / YYYYMMDD） */
const TODAY_YMD = formatTodayYmd();
const TODAY_ISO = `${TODAY_YMD.slice(0, 4)}-${TODAY_YMD.slice(4, 6)}-${TODAY_YMD.slice(6, 8)}`;

/** アプリ全体の状態管理オブジェクト */
const state = {
  viewMode: "step1", // 'step1'（初期表示） | 'step2' | 'both'
  targetSpecId: "48k_24_mono",
  files: [],        // inspectAudioFile結果 + { id, arrayBuffer }
  nextFileId: 1,
  renameRule: {
    templateId: "project_actor_date_seq",
    projectName: "新作ゲームPV",
    actorName: "立花律",
    charaName: "アリア",
    dateStr: TODAY_YMD,
    startIndex: 1,
    digits: 2
  },
  invoice: {
    clientName: "株式会社サンプル制作",
    invoiceNumber: `INV-${TODAY_YMD}-01`,
    subject: "新作ゲームPV 音声収録・納品分（立花律）",
    issueDate: TODAY_ISO,
    dueDate: addDaysIso(TODAY_ISO, 30),
    deliveryDate: TODAY_ISO,
    items: [
      {
        description: "新作ゲームPV 音声データ納品（48kHz / 24bit / Mono WAV）",
        quantity: 1,
        unit: "式",
        unitPrice: 10000
      }
    ],
    taxRatePct: 10,
    withholdingEnabled: true,
    separateTaxBase: true,
    invoiceStatus: "exempt", // 'exempt' | 'qualified'
    adjustmentRatePct: 0,
    baseOverride: null,
    selectedPlanId: "as_is",
    targetTakeHome: 10000,
    registrationNumber: "",
    issuerName: "立花 律（サンプル）",
    issuerAddress: "",
    issuerContact: "",
    bankInfo: "",
    notes: "振込手数料はご負担をお願いいたします。報酬本体と消費税額を区分記載しております。",
    saveProfileOptIn: false
  },
  step1Summary: {
    transferred: false,
    fileCount: 0,
    totalDurationSec: 0
  },
  player: {
    audioCtx: null,
    activeSource: null,
    activeGain: null,
    activeFileId: null,
    isPlaying: false,
    offsetSec: 0,
    startedAtCtx: 0,
    durationSec: 0,
    volume: 0.88,
    rafId: 0
  }
};

let viewSegmentedCtrl = null;
let targetSpecSegmentedCtrl = null;
let taxRateSegmentedCtrl = null;
let invoiceStatusSegmentedCtrl = null;

let cachedDemoVoiceBuffer = null;

/**
 * ページ読み込み完了時にテーマ・UI部品・Step1/2の全イベントを初期化する。
 */
function bootApp() {
  initTheme();
  initInfoTooltips();
  initElasticSliders(document);
  initMagneticAndTilt(document);
  loadOptInProfileIfEnabled();
  initializeFormValues();
  bindNavigationAndModes();
  bindStep1Controls();
  bindStep2Controls();
  bindPlayerControls();
  renderRecommendedPatterns();
  renderDisclaimers();
  renderStep2All();

  const qs = new URLSearchParams(window.location.search);
  const reqView = qs.get("view");
  if (reqView === "step2" || reqView === "both" || reqView === "step1") {
    setViewMode(reqView);
    viewSegmentedCtrl?.selectByValue(reqView, false);
  }

  // ?demo=1 がURLに付いている場合は、開いた直後に実声デモ5本＋請求書自動転記まで展開する
  if (qs.get("demo") === "1") {
    runDemoDelivery(false);
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", bootApp);
} else {
  bootApp();
}

/**
 * ライト（IMG_5510.png Liquid Glass）とダーク（Obsidian Micro-Glass）を切り替える。
 */
function initTheme() {
  const root = document.documentElement;
  const qs = new URLSearchParams(window.location.search);
  const qsTheme = qs.get("theme");
  let savedTheme = "light";

  try {
    const stored = window.localStorage.getItem(STORAGE_THEME_KEY);
    if (stored === "dark" || stored === "light") savedTheme = stored;
  } catch {
    // ストレージ無効環境でも無視して継続
  }

  const initial = qsTheme === "dark" || qsTheme === "light" ? qsTheme : savedTheme;
  applyTheme(initial);

  document.getElementById("btn-theme-switch")?.addEventListener("click", () => {
    const next = root.getAttribute("data-theme") === "dark" ? "light" : "dark";
    applyTheme(next);
    try {
      window.localStorage.setItem(STORAGE_THEME_KEY, next);
    } catch {
      // 保存失敗時は無視
    }
    showToast(next === "dark" ? "ダークモード（Obsidian）へ切り替えました" : "ライトモード（Liquid Glass）へ切り替えました");
  });
}

function applyTheme(mode) {
  document.documentElement.setAttribute("data-theme", mode);
  setText("theme-switch-label", mode === "dark" ? "Dark" : "Light");
  setText("theme-switch-orb", mode === "dark" ? "☾" : "☀");
}

/**
 * 入力欄の初期値を現在の state から埋める。
 */
function initializeFormValues() {
  setValue("inp-project-name", state.renameRule.projectName);
  setValue("inp-actor-name", state.renameRule.actorName);
  setValue("inp-chara-name", state.renameRule.charaName);
  setValue("inp-delivery-date", state.renameRule.dateStr);
  setValue("inp-start-index", String(state.renameRule.startIndex));

  setValue("inv-client-name", state.invoice.clientName);
  setValue("inv-number", state.invoice.invoiceNumber);
  setValue("inv-subject", state.invoice.subject);
  setValue("inv-issue-date", state.invoice.issueDate);
  setValue("inv-due-date", state.invoice.dueDate);
  setValue("inv-delivery-date", state.invoice.deliveryDate);
  setValue("inp-target-takehome", String(state.invoice.targetTakeHome));
  setValue("inv-t-number", state.invoice.registrationNumber);
  setValue("inv-issuer-name", state.invoice.issuerName);
  setValue("inv-issuer-address", state.invoice.issuerAddress);
  setValue("inv-issuer-contact", state.invoice.issuerContact);
  setValue("inv-bank-info", state.invoice.bankInfo);
  setValue("inv-notes", state.invoice.notes);

  const saveChk = document.getElementById("chk-save-profile");
  if (saveChk) saveChk.checked = state.invoice.saveProfileOptIn;
  const whChk = document.getElementById("chk-withholding");
  if (whChk) whChk.checked = state.invoice.withholdingEnabled;
  const sepChk = document.getElementById("chk-separate-tax");
  if (sepChk) sepChk.checked = state.invoice.separateTaxBase;
}

/**
 * Step1/2切替（Spring Segmented）と左ドックナビを結線する。
 */
function bindNavigationAndModes() {
  viewSegmentedCtrl = initSpringSegmented(document.getElementById("view-mode-segmented"), (val) => {
    setViewMode(val);
  });

  const dockBtns = document.querySelectorAll(".dock-btn[data-target]");
  dockBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      dockBtns.forEach((b) => b.classList.remove("is-active"));
      btn.classList.add("is-active");

      const reqView = btn.dataset.view;
      if (state.viewMode !== "both" && reqView && reqView !== "both" && state.viewMode !== reqView) {
        setViewMode("both");
        viewSegmentedCtrl.selectByValue("both", false);
      }

      const target = document.getElementById(btn.dataset.target);
      if (target && !target.classList.contains("is-hidden")) {
        target.scrollIntoView({ behavior: "smooth", block: "start" });
      } else {
        document.getElementById("section-upload")?.scrollIntoView({ behavior: "smooth", block: "start" });
        showToast("まず『5本デモで試す』か音声ドロップをお試しください");
      }
    });
  });
}

function setViewMode(mode) {
  state.viewMode = mode;
  const s1 = document.getElementById("step1-workspace");
  const s2 = document.getElementById("step2-workspace");
  if (s1) s1.classList.toggle("is-hidden", mode === "step2");
  if (s2) s2.classList.toggle("is-hidden", mode === "step1");
  requestAnimationFrame(() => {
    taxRateSegmentedCtrl?.refresh();
    invoiceStatusSegmentedCtrl?.refresh();
    targetSpecSegmentedCtrl?.refresh();
  });
}

/* ==================== STEP 1：納品検査・変換・見比べZIP ==================== */

function bindStep1Controls() {
  targetSpecSegmentedCtrl = initSpringSegmented(document.getElementById("target-spec-segmented"), (val) => {
    if (!DELIVERY_SPECS[val]) return;
    state.targetSpecId = val;
    state.files = reevaluateInspectedFiles(state.files, val);
    renderStep1All();
    showToast(`納品目標を「${DELIVERY_SPECS[val].label}」へ切り替えました`);
  });

  document.getElementById("btn-demo-delivery")?.addEventListener("click", () => {
    runDemoDelivery(true);
  });

  const dropzone = document.getElementById("dropzone");
  const fileInput = document.getElementById("audio-files-input");
  if (dropzone && fileInput) {
    dropzone.addEventListener("click", () => fileInput.click());
    dropzone.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        fileInput.click();
      }
    });
    dropzone.addEventListener("dragover", (e) => {
      e.preventDefault();
      dropzone.classList.add("is-dragover");
    });
    dropzone.addEventListener("dragleave", () => dropzone.classList.remove("is-dragover"));
    dropzone.addEventListener("drop", (e) => {
      e.preventDefault();
      dropzone.classList.remove("is-dragover");
      const files = Array.from(e.dataTransfer?.files || []);
      if (files.length > 0) handleUploadedBatch(files);
    });
    fileInput.addEventListener("change", () => {
      const files = Array.from(fileInput.files || []);
      if (files.length > 0) handleUploadedBatch(files);
      fileInput.value = "";
    });
  }

  document.getElementById("btn-fix-all-names")?.addEventListener("click", () => {
    if (state.files.length === 0) return;
    state.files = state.files.map((item) => {
      const fixed = normalizeFileName(item.fileName);
      const decodedAudio = item.channels ? { sampleRate: item.sampleRate, channels: item.channels } : null;
      const updated = inspectAudioFile({
        fileName: fixed,
        sizeBytes: item.sizeBytes,
        arrayBuffer: item.arrayBuffer,
        decodedAudio,
        targetSpecId: state.targetSpecId
      });
      updated.id = item.id;
      updated.arrayBuffer = item.arrayBuffer;
      updated.convertedInfo = item.convertedInfo;
      return updated;
    });
    renderStep1All();
    showToast("全ファイルのNFD濁点分解と禁則文字を安全なNFCへ修正しました");
  });

  document.getElementById("btn-convert-all")?.addEventListener("click", () => {
    convertAllFilesToTargetSpec();
  });

  document.getElementById("btn-clear-files")?.addEventListener("click", () => {
    stopPlayback();
    state.files = [];
    document.getElementById("section-inspect")?.classList.add("is-hidden");
    document.getElementById("section-rename")?.classList.add("is-hidden");
    document.getElementById("mini-player-dock")?.classList.add("is-hidden");
    showToast("検査リストを空にしました");
  });

  // リネーム設定入力欄のリアルタイム反映
  const bindRenameInput = (id, key, isNum = false) => {
    document.getElementById(id)?.addEventListener("input", (e) => {
      state.renameRule[key] = isNum ? Number(e.target.value || 1) : e.target.value;
      renderRenamePreview();
    });
  };
  bindRenameInput("inp-project-name", "projectName");
  bindRenameInput("inp-actor-name", "actorName");
  bindRenameInput("inp-chara-name", "charaName");
  bindRenameInput("inp-delivery-date", "dateStr");
  bindRenameInput("inp-start-index", "startIndex", true);

  document.getElementById("btn-download-zip")?.addEventListener("click", () => {
    downloadConvertedZip();
  });

  document.getElementById("btn-transfer-step2")?.addEventListener("click", () => {
    transferStep1ToStep2(true);
    setViewMode("step2");
    viewSegmentedCtrl?.selectByValue("step2", false);
    document.getElementById("section-invoice")?.scrollIntoView({ behavior: "smooth", block: "start" });
  });
}

/**
 * 複数アップロードされた音声ファイルを上限ガード（50MB/200MB/50本）付きでローカル検査する。
 */
async function handleUploadedBatch(rawFiles) {
  const existingBytes = state.files.reduce((sum, f) => sum + (f.sizeBytes || 0), 0);
  const { accepted, rejected } = validateUploadBatch(rawFiles, state.files.length, existingBytes);

  if (rejected.length > 0) {
    showToast(`${rejected[0].fileName}: ${rejected[0].reason}`);
  }
  if (accepted.length === 0) return;

  toggleRadarScan(true, `${accepted.length}本の納品音声をローカル解析しています…`);

  const newItems = [];
  for (const file of accepted) {
    try {
      const arrayBuffer = await file.arrayBuffer();
      const head = new Uint8Array(arrayBuffer.slice(0, 12));
      const isRiffWave = head.length >= 12 &&
        String.fromCharCode(head[0], head[1], head[2], head[3]) === "RIFF" &&
        String.fromCharCode(head[8], head[9], head[10], head[11]) === "WAVE";

      let decodedAudio = null;
      if (!isRiffWave) {
        try {
          const ctx = ensureAudioContext();
          const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
          const chs = [];
          for (let ch = 0; ch < decoded.numberOfChannels; ch += 1) {
            chs.push(new Float32Array(decoded.getChannelData(ch)));
          }
          decodedAudio = { sampleRate: decoded.sampleRate, channels: chs };
        } catch {
          decodedAudio = null;
        }
      }

      const inspected = inspectAudioFile({
        fileName: file.name,
        sizeBytes: file.size,
        arrayBuffer,
        decodedAudio,
        targetSpecId: state.targetSpecId
      });
      inspected.id = state.nextFileId++;
      inspected.arrayBuffer = arrayBuffer;
      newItems.push(inspected);
    } catch {
      showToast(`「${file.name}」の解析に失敗しました（非破損かご確認ください）`);
    }
  }

  state.files.push(...newItems);
  toggleRadarScan(false);
  renderStep1All();
  if (newItems.length > 0) {
    showToast(`${newItems.length}本の検査が完了しました。録音データや音声は外部送信されないので安心して使えます。`);
  }
}

/**
 * 同梱の実声サンプル（./assets/demo-voice.mp3）を読み込み、5パターンの納品音声を生成・検査・Step2へ転記する。
 * withRadar: スキャン演出とトーストを表示するか → 戻り値: Promise<void>
 */
async function runDemoDelivery(withRadar = true) {
  stopPlayback();
  if (withRadar) {
    toggleRadarScan(true, "実声5本デモを読み込んで一括スキャン中…");
  }

  try {
    if (!cachedDemoVoiceBuffer) {
      const res = await fetch("./assets/demo-voice.mp3");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const mp3Buf = await res.arrayBuffer();
      const ctx = ensureAudioContext();
      const decoded = await ctx.decodeAudioData(mp3Buf.slice(0));
      const mono = new Float32Array(decoded.getChannelData(0));
      cachedDemoVoiceBuffer = { sampleRate: decoded.sampleRate, channels: [mono] };
    }

    const demoFiles = generateDemoDeliveryFiles(cachedDemoVoiceBuffer);
    state.files = demoFiles.map((f) => {
      const item = inspectAudioFile({
        fileName: f.fileName,
        sizeBytes: f.sizeBytes,
        arrayBuffer: f.arrayBuffer,
        targetSpecId: state.targetSpecId
      });
      item.id = state.nextFileId++;
      item.arrayBuffer = f.arrayBuffer;
      return item;
    });

    renderStep1All();
    transferStep1ToStep2(false);
    toggleRadarScan(false);
    if (withRadar) {
      showToast("実声5本（NFD・Stereo・32bit float過大・音割れ?・正常）を検査しました");
    }
  } catch {
    toggleRadarScan(false);
    showToast("実声デモの読込に失敗しました。ローカルサーバ経由で開くか音声ファイルをドロップしてください");
  }
}

/**
 * 仕様外の音声（Stereo混入・44.1kHz・32bit float・音割れ過大・圧縮音源）を指定のWAV規格へ一括変換する。
 */
function convertAllFilesToTargetSpec() {
  if (state.files.length === 0) return;
  let convertedCount = 0;

  state.files = state.files.map((item) => {
    if (!item.channels || item.channels.length === 0 || !item.sampleRate) {
      return item;
    }
    if (!item.needsAudioConvert) {
      return item;
    }

    const res = convertAudioToDeliverySpec(item.channels, item.sampleRate, state.targetSpecId, {
      resampleMethod: "cubic",
      ceilingDb: -1.0
    });
    convertedCount += 1;

    // 変換したWAVを新しい音声データとして再検査し、緑の合格表示に更新する
    const nextFileName = item.fileName.replace(/\.[^.]+$/, "") + `.${res.spec.ext}`;
    const updated = inspectAudioFile({
      fileName: nextFileName,
      sizeBytes: res.buffer.byteLength,
      arrayBuffer: res.buffer,
      targetSpecId: state.targetSpecId
    });
    updated.id = item.id;
    updated.arrayBuffer = res.buffer;
    updated.convertedInfo = {
      fromRate: item.sampleRate,
      fromBit: item.bitDepthLabel,
      fromCh: item.numChannels,
      beforePeakDb: res.beforePeakDb,
      afterPeakDb: res.afterPeakDb
    };
    return updated;
  });

  renderStep1All();
  if (convertedCount > 0) {
    showToast(`${convertedCount}本を ${DELIVERY_SPECS[state.targetSpecId].shortLabel}（-1.0dBTP天井）へ変換しました`);
  } else {
    showToast("すべての音声がすでに指定の納品規格を満たしています");
  }
}

/**
 * Step 1 の検査リスト・サマリー・見比べリネーム一覧をすべて最新状態へ描画する。
 */
function renderStep1All() {
  if (state.files.length === 0) return;
  document.getElementById("section-inspect")?.classList.remove("is-hidden");
  document.getElementById("section-rename")?.classList.remove("is-hidden");
  document.getElementById("mini-player-dock")?.classList.remove("is-hidden");

  renderInspectList();
  renderRenamePreview();
  initMagneticAndTilt(document);
  targetSpecSegmentedCtrl?.refresh();
}

function renderInspectList() {
  const list = document.getElementById("file-inspect-list");
  if (!list) return;
  list.replaceChildren();

  let okCount = 0;
  let warnCount = 0;
  let dangerCount = 0;
  let totalDuration = 0;
  const targetSpec = DELIVERY_SPECS[state.targetSpecId];
  const levelLabelMap = { ok: "緑・合格", warn: "黄・要調整", danger: "赤・要修正" };

  const shortIssueLabels = {
    nfd_decomposed: "NFD濁点分解",
    prohibited_chars: "禁則文字混入",
    fullwidth_or_space: "全角・空白",
    extension_variant: "拡張子ゆれ",
    sample_rate_mismatch: "周波数違い",
    channel_mismatch: "Stereo混入",
    float_bit_depth: "32bit float",
    bit_depth_mismatch: "bit深度違い",
    clipping_detected: "音割れあり",
    peak_hot: "ピーク高め",
    compressed_audio: "圧縮音源"
  };

  state.files.forEach((item, index) => {
    totalDuration += item.durationSec || 0;
    if (item.level === "ok") okCount += 1;
    else if (item.level === "warn") warnCount += 1;
    else dangerCount += 1;

    const row = document.createElement("article");
    row.className = "file-inspect-row tilt-card";
    row.dataset.level = item.level;

    // 1列目：ファイル名 ＋ ⓘガラス詳細カード ＋ 短い問題ラベル
    const nameBlock = document.createElement("div");
    nameBlock.className = "file-name-block";

    const nameRow = document.createElement("div");
    nameRow.className = "section-title-wrap";

    const nameMain = document.createElement("div");
    nameMain.className = "file-name-main";
    nameMain.textContent = `${index + 1}. ${item.fileName}`;

    const rowTip = document.createElement("button");
    rowTip.type = "button";
    rowTip.className = "info-tip-btn";
    rowTip.textContent = "ⓘ";
    rowTip.setAttribute("aria-label", `${item.fileName}の詳細検査内容`);
    rowTip.dataset.tipTag = levelLabelMap[item.level] || "検査詳細";
    rowTip.dataset.tipTitle = item.fileName;
    if (item.issues.length === 0) {
      rowTip.dataset.tipBody = item.convertedInfo
        ? `変換前の規格（${item.convertedInfo.fromCh}ch / ${(item.convertedInfo.fromRate / 1000).toFixed(1)}kHz / ${item.convertedInfo.fromBit}）から目標仕様へ変換済みです。`
        : "音声スペック・ファイル名ともにそのまま納品できる合格状態です。";
    } else {
      rowTip.dataset.tipBody = "検出された問題点と直し方です。上の修正・変換ボタン1つでまとめて整えられます。";
      rowTip.dataset.tipPoints = item.issues.map((iss) => iss.message).join("|");
    }

    nameRow.append(nameMain, rowTip);
    nameBlock.appendChild(nameRow);

    const issuesWrap = document.createElement("div");
    issuesWrap.className = "file-issues-list";

    if (item.issues.length === 0) {
      const okBadge = document.createElement("span");
      okBadge.className = "issue-badge issue-badge--ok";
      okBadge.textContent = item.convertedInfo ? "変換済み (-1.0dBTP)" : "合格";
      issuesWrap.appendChild(okBadge);
    } else {
      item.issues.forEach((iss) => {
        const badge = document.createElement("span");
        badge.className = `issue-badge issue-badge--${iss.level}`;
        badge.textContent = shortIssueLabels[iss.code] || iss.message;
        issuesWrap.appendChild(badge);
      });
    }
    nameBlock.appendChild(issuesWrap);

    // 2列目：音声仕様ピル（Hz / bit / ch / True Peak / 尺）
    const specsWrap = document.createElement("div");
    specsWrap.className = "file-specs-pills";

    const hzPill = document.createElement("span");
    const hzOk = item.sampleRate === targetSpec.sampleRate;
    hzPill.className = `spec-pill${item.sampleRate > 0 && !hzOk ? " is-bad" : ""}`;
    hzPill.textContent = item.sampleRate > 0 ? `${(item.sampleRate / 1000).toFixed(1)}kHz` : "-- kHz";

    const bitPill = document.createElement("span");
    const bitBad = item.isFloat || (item.isWav && item.bitDepth !== targetSpec.bitDepth);
    bitPill.className = `spec-pill${item.isFloat ? " is-bad" : (!item.bitDepthSupported || bitBad ? " is-warn" : "")}`;
    bitPill.textContent = item.bitDepthLabel;

    const chPill = document.createElement("span");
    const chOk = item.numChannels === targetSpec.channels;
    chPill.className = `spec-pill${item.numChannels > 0 && !chOk ? " is-bad" : ""}`;
    chPill.textContent = item.numChannels === 1 ? "Mono (1ch)" : (item.numChannels === 2 ? "Stereo (2ch)" : `${item.numChannels}ch`);

    const peakPill = document.createElement("span");
    const peakBad = item.clipCount > 0 || item.truePeakDb > 0;
    const peakWarn = !peakBad && item.truePeakDb > -1.0;
    peakPill.className = `spec-pill${peakBad ? " is-bad" : (peakWarn ? " is-warn" : "")}`;
    peakPill.textContent = `Peak ${item.truePeakDb} dBTP` + (item.clipCount > 0 ? ` (割れ${item.clipCount})` : "");

    const durPill = document.createElement("span");
    durPill.className = "spec-pill";
    durPill.textContent = `${item.durationSec.toFixed(1)}秒`;

    specsWrap.append(hzPill, bitPill, chPill, peakPill, durPill);

    // 3列目：試聴ボタン ＋ 信号機チップ
    const actionsWrap = document.createElement("div");
    actionsWrap.className = "file-row-actions";

    const playBtn = document.createElement("button");
    playBtn.type = "button";
    playBtn.className = "btn-magnetic btn-glass btn-sm";
    playBtn.textContent = "▶ 試聴";
    playBtn.disabled = !(item.channels && item.channels.length > 0);
    playBtn.addEventListener("click", () => {
      playInspectedFile(item);
    });

    const levelChip = document.createElement("span");
    levelChip.className = `signal-chip signal-chip--${item.level}`;
    levelChip.textContent = levelLabelMap[item.level] || "確認";

    actionsWrap.append(playBtn, levelChip);
    row.append(nameBlock, specsWrap, actionsWrap);
    list.appendChild(row);
  });

  setText("inspect-count-total", `${state.files.length}本 / ${formatDurationLabel(totalDuration)}`);
  setText("inspect-count-ok", `緑 ${okCount}`);
  setText("inspect-count-warn", `黄 ${warnCount}`);
  setText("inspect-count-danger", `赤 ${dangerCount}`);
}

/**
 * 左列の「推奨ルール」カードを描画し、クリックでリネーム規則へ反映する（スッキリ2行構成）。
 */
function renderRecommendedPatterns() {
  const container = document.getElementById("recommended-patterns-list");
  if (!container) return;
  container.replaceChildren();

  RECOMMENDED_PATTERNS.forEach((pat) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `template-example-card${state.renameRule.templateId === pat.id ? " is-selected" : ""}`;
    btn.title = pat.why;

    const patLine = document.createElement("span");
    patLine.className = "template-pattern";
    patLine.textContent = pat.pattern;

    const sampleLine = document.createElement("span");
    sampleLine.className = "template-sample";
    sampleLine.textContent = `${pat.label} — 例: ${pat.sample}`;

    btn.append(patLine, sampleLine);
    btn.addEventListener("click", () => {
      state.renameRule.templateId = pat.id;
      renderRecommendedPatterns();
      renderRenamePreview();
      showToast(`リネーム規則「${pat.label}」を適用しました`);
    });
    container.appendChild(btn);
  });
}

/**
 * 右列の「あなたの出力予定リスト（変換・NFC保護済み）」を最新化する。
 */
function renderRenamePreview() {
  const list = document.getElementById("rename-preview-list");
  if (!list) return;
  list.replaceChildren();

  const spec = DELIVERY_SPECS[state.targetSpecId];
  setText("zip-spec-badge", spec.shortLabel);

  const renamed = buildRenamedFileList(state.files, {
    ...state.renameRule,
    targetExt: spec.ext
  });

  renamed.forEach((entry) => {
    const item = document.createElement("div");
    item.className = "rename-preview-item";

    const beforeEl = document.createElement("span");
    beforeEl.className = "rename-before";
    beforeEl.textContent = `元: ${entry.originalName}`;

    const afterEl = document.createElement("span");
    afterEl.className = "rename-after";
    afterEl.textContent = `出力: ${entry.outputName}`;

    item.append(beforeEl, afterEl);
    list.appendChild(item);
  });
}

/**
 * 必要に応じて自動で目標WAV規格へ変換し、UTF-8フラグ付きStore ZIPとしてダウンロードさせる。
 */
function downloadConvertedZip() {
  if (state.files.length === 0) {
    showToast("先に納品ファイルを読み込むかデモを実行してください");
    return;
  }

  const spec = DELIVERY_SPECS[state.targetSpecId];
  const renamed = buildRenamedFileList(state.files, {
    ...state.renameRule,
    targetExt: spec.ext
  });

  const zipEntries = [];
  for (let i = 0; i < state.files.length; i += 1) {
    const item = state.files[i];
    const targetName = renamed[i].outputName;
    let payloadBuffer = item.arrayBuffer;

    // まだ目標規格（48k/24bit/Mono等）に変換されていないファイルがあれば、ZIP同梱前に自動で変換する
    if (item.needsAudioConvert && item.channels && item.channels.length > 0 && item.sampleRate) {
      const converted = convertAudioToDeliverySpec(item.channels, item.sampleRate, state.targetSpecId, {
        resampleMethod: "cubic",
        ceilingDb: -1.0
      });
      payloadBuffer = converted.buffer;
    }

    zipEntries.push({
      name: targetName,
      data: payloadBuffer
    });
  }

  const zipBytes = buildStoreZip(zipEntries);
  const blob = new Blob([zipBytes], { type: "application/zip" });
  const url = URL.createObjectURL(blob);

  const safeZipBase = `${state.renameRule.projectName}_${state.renameRule.actorName}_${state.renameRule.dateStr}`
    .normalize("NFC")
    .replace(/[\u0000-\u001f<>:"/\\|?*\s]+/g, "_");
  const dlName = `${safeZipBase || "voice_delivery"}.zip`;

  const a = document.createElement("a");
  a.href = url;
  a.download = dlName;
  document.body.appendChild(a);
  a.click();
  a.remove();

  setTimeout(() => URL.revokeObjectURL(url), 4000);
  showToast(`「${dlName}」（${zipEntries.length}本・UTF-8保護）をZIP保存しました`);
}

/* ==================== STEP 2：請求書作成・源泉・インボイス ==================== */

function bindStep2Controls() {
  document.getElementById("btn-transfer-banner")?.addEventListener("click", () => {
    transferStep1ToStep2(true);
  });

  taxRateSegmentedCtrl = initSpringSegmented(document.getElementById("tax-rate-segmented"), (val) => {
    state.invoice.taxRatePct = Number(val);
    renderStep2All();
  });

  invoiceStatusSegmentedCtrl = initSpringSegmented(document.getElementById("invoice-status-segmented"), (val) => {
    state.invoice.invoiceStatus = val === "qualified" ? "qualified" : "exempt";
    if (state.invoice.invoiceStatus === "qualified") {
      state.invoice.adjustmentRatePct = 0;
      state.invoice.baseOverride = null;
      state.invoice.selectedPlanId = "as_is";
    }
    renderStep2All();
  });

  const bindInvoiceText = (id, key, isPii = false) => {
    document.getElementById(id)?.addEventListener("input", (e) => {
      state.invoice[key] = e.target.value;
      if (isPii) persistOptInProfileIfEnabled();
      renderStep2All();
    });
  };

  bindInvoiceText("inv-client-name", "clientName");
  bindInvoiceText("inv-number", "invoiceNumber");
  bindInvoiceText("inv-subject", "subject");
  bindInvoiceText("inv-issue-date", "issueDate");
  bindInvoiceText("inv-due-date", "dueDate");
  bindInvoiceText("inv-delivery-date", "deliveryDate");
  bindInvoiceText("inv-notes", "notes");

  // 発行元の個人情報（オプトイン時のみ保存）
  bindInvoiceText("inv-t-number", "registrationNumber", true);
  bindInvoiceText("inv-issuer-name", "issuerName", true);
  bindInvoiceText("inv-issuer-address", "issuerAddress", true);
  bindInvoiceText("inv-issuer-contact", "issuerContact", true);
  bindInvoiceText("inv-bank-info", "bankInfo", true);

  document.getElementById("btn-add-item")?.addEventListener("click", () => {
    state.invoice.items.push({
      description: "整音・追加収録対応",
      quantity: 1,
      unit: "式",
      unitPrice: 3000
    });
    renderInvoiceItemsEditor();
    renderStep2All();
  });

  document.getElementById("chk-withholding")?.addEventListener("change", (e) => {
    state.invoice.withholdingEnabled = e.target.checked;
    renderStep2All();
  });

  document.getElementById("chk-separate-tax")?.addEventListener("change", (e) => {
    state.invoice.separateTaxBase = e.target.checked;
    renderStep2All();
  });

  document.getElementById("inp-target-takehome")?.addEventListener("input", (e) => {
    state.invoice.targetTakeHome = Math.max(0, Number(e.target.value) || 0);
    if (state.invoice.selectedPlanId === "reverse_target") {
      // 目標手取りプラン適用中は入力と同時に逆算額も追従させる
      const plans = buildExemptFourPlans({
        baseAmount: getInvoiceRawSubtotal(),
        taxRatePct: state.invoice.taxRatePct,
        withholdingEnabled: state.invoice.withholdingEnabled,
        separateTaxBase: state.invoice.separateTaxBase,
        targetTakeHome: state.invoice.targetTakeHome
      });
      const rev = plans.find((p) => p.id === "reverse_target");
      if (rev) state.invoice.baseOverride = rev.subtotalExclTax;
    }
    renderStep2All();
  });

  document.getElementById("btn-reset-adjustment")?.addEventListener("click", () => {
    state.invoice.adjustmentRatePct = 0;
    state.invoice.baseOverride = null;
    state.invoice.selectedPlanId = "as_is";
    renderStep2All();
    showToast("価格調整を 0%（そのまま請求）へ戻しました");
  });

  // 発行元情報保存（デフォルトOFF）スイッチ
  document.getElementById("chk-save-profile")?.addEventListener("change", (e) => {
    state.invoice.saveProfileOptIn = e.target.checked;
    if (e.target.checked) {
      persistOptInProfileIfEnabled();
      showToast("発行元情報をお使いのブラウザだけに保存します");
    } else {
      wipeStoredProfileOnly();
      showToast("ブラウザへの発行元情報保存をOFFにし、保存済みデータを削除しました");
    }
  });

  // 全データ完全消去ボタン
  document.getElementById("btn-wipe-all-data")?.addEventListener("click", () => {
    wipeAllPersonalData();
  });

  // ぼいログ連携1行サマリーコピー
  document.getElementById("btn-copy-voilog")?.addEventListener("click", async () => {
    const summaryText = buildCurrentVoiLogSummary();
    try {
      await navigator.clipboard.writeText(summaryText);
      showToast("個人情報を除いたぼいログ連携用1行サマリーをコピーしました");
    } catch {
      showToast("コピー準備完了（サマリー欄から手動コピーも可能です）");
    }
  });

  // A4 PDF 印刷・保存
  document.getElementById("btn-print-invoice")?.addEventListener("click", () => {
    window.print();
  });

  renderInvoiceItemsEditor();
}

/**
 * Step 1 の「件名（案件名＋活動名）・納品日・本数・合計尺」を Step 2 請求書へ自動転記する。
 */
function transferStep1ToStep2(withToast = true) {
  if (state.files.length === 0) {
    if (withToast) showToast("先に Step 1 で音声ファイルを読み込むかデモを実行してください");
    return;
  }

  const totalSec = state.files.reduce((sum, f) => sum + (f.durationSec || 0), 0);
  const count = state.files.length;
  const spec = DELIVERY_SPECS[state.targetSpecId];
  const project = state.renameRule.projectName.trim() || "音声収録案件";
  const actor = state.renameRule.actorName.trim() || "声優";
  const ymd = (state.renameRule.dateStr || TODAY_YMD).replace(/[^0-9]/g, "");
  const isoDelivery = ymd.length === 8
    ? `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}`
    : TODAY_ISO;

  state.step1Summary = {
    transferred: true,
    fileCount: count,
    totalDurationSec: totalSec
  };

  state.invoice.subject = `${project} 音声収録・納品分（${actor}）`;
  state.invoice.deliveryDate = isoDelivery;
  state.invoice.invoiceNumber = `INV-${ymd || TODAY_YMD}-01`;

  // 明細1行目を Step 1 の納品実績（本数・合計尺・規格）で上書きし、単価は既存の単価目安または 2,000円/本 を設定
  const currentUnitPrice = state.invoice.items[0]?.unitPrice === 10000
    ? 2000
    : (state.invoice.items[0]?.unitPrice || 2000);
  const durLabel = formatDurationLabel(totalSec);
  state.invoice.items[0] = {
    description: `${project} 音声データ納品（計${count}本 / 合計尺 ${durLabel} / ${spec.shortLabel}）`,
    quantity: count,
    unit: "本",
    unitPrice: currentUnitPrice
  };
  state.invoice.targetTakeHome = Math.max(0, Math.round(count * currentUnitPrice));

  setValue("inv-subject", state.invoice.subject);
  setValue("inv-delivery-date", state.invoice.deliveryDate);
  setValue("inv-number", state.invoice.invoiceNumber);
  setValue("inp-target-takehome", String(state.invoice.targetTakeHome));

  setText(
    "transfer-status-title",
    `Step 1 から転記済み：${project}（${count}本・合計尺 ${durLabel}）`
  );
  setText(
    "transfer-status-meta",
    `納品日 ${isoDelivery} ・ 規格 ${spec.shortLabel} を請求書の件名と明細1行目へ反映しました。`
  );

  renderInvoiceItemsEditor();
  renderStep2All();
  if (withToast) {
    showToast(`Step 1 の納品データ（${count}本 / ${durLabel}）を請求書へ転記しました`);
  }
}

/**
 * 請求書の明細編集行を DOM API だけで構築する（XSS防止のため textContent / value のみ）。
 */
function renderInvoiceItemsEditor() {
  const container = document.getElementById("invoice-items-list");
  if (!container) return;
  container.replaceChildren();

  state.invoice.items.forEach((item, idx) => {
    const row = document.createElement("div");
    row.className = "invoice-item-row";

    const descInput = document.createElement("input");
    descInput.type = "text";
    descInput.className = "studio-input";
    descInput.value = item.description;
    descInput.placeholder = "品目・内容";
    descInput.setAttribute("aria-label", `明細${idx + 1} 品目`);
    descInput.addEventListener("input", () => {
      state.invoice.items[idx].description = descInput.value;
      renderStep2All();
    });

    const qtyInput = document.createElement("input");
    qtyInput.type = "number";
    qtyInput.className = "studio-input";
    qtyInput.min = "0";
    qtyInput.step = "1";
    qtyInput.value = String(item.quantity);
    qtyInput.setAttribute("aria-label", `明細${idx + 1} 数量`);
    qtyInput.addEventListener("input", () => {
      state.invoice.items[idx].quantity = Math.max(0, Number(qtyInput.value) || 0);
      renderStep2All();
    });

    const unitInput = document.createElement("input");
    unitInput.type = "text";
    unitInput.className = "studio-input";
    unitInput.value = item.unit;
    unitInput.setAttribute("aria-label", `明細${idx + 1} 単位`);
    unitInput.addEventListener("input", () => {
      state.invoice.items[idx].unit = unitInput.value;
      renderStep2All();
    });

    const priceInput = document.createElement("input");
    priceInput.type = "number";
    priceInput.className = "studio-input";
    priceInput.min = "0";
    priceInput.step = "100";
    priceInput.value = String(item.unitPrice);
    priceInput.setAttribute("aria-label", `明細${idx + 1} 単価`);
    priceInput.addEventListener("input", () => {
      state.invoice.items[idx].unitPrice = Math.max(0, Number(priceInput.value) || 0);
      renderStep2All();
    });

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "btn-magnetic btn-glass btn-sm";
    delBtn.textContent = "削除";
    delBtn.disabled = state.invoice.items.length <= 1;
    delBtn.addEventListener("click", () => {
      if (state.invoice.items.length <= 1) return;
      state.invoice.items.splice(idx, 1);
      renderInvoiceItemsEditor();
      renderStep2All();
    });

    row.append(descInput, qtyInput, unitInput, priceInput, delBtn);
    container.appendChild(row);
  });
}

function getInvoiceRawSubtotal() {
  return state.invoice.items.reduce(
    (sum, it) => sum + Math.round((Number(it.quantity) || 0) * (Number(it.unitPrice) || 0)),
    0
  );
}

/**
 * Step 2 の計算結果・源泉比較・4案カード・6項目チェック・A4プレビュー・1行サマリーをすべて更新する。
 */
function renderStep2All() {
  const isQualified = state.invoice.invoiceStatus === "qualified";
  document.getElementById("exempt-panel")?.classList.toggle("is-hidden", isQualified);
  document.getElementById("qualified-panel")?.classList.toggle("is-hidden", !isQualified);

  const totals = calculateInvoiceTotals({
    items: state.invoice.items,
    adjustmentRatePct: state.invoice.adjustmentRatePct,
    baseOverride: state.invoice.baseOverride,
    taxRatePct: state.invoice.taxRatePct,
    withholdingEnabled: state.invoice.withholdingEnabled,
    separateTaxBase: state.invoice.separateTaxBase
  });

  renderWithholdingComparison(totals);
  renderExemptPlans(totals);
  renderTNumberStatus();
  renderReq6Checklist();
  renderInvoicePaper(totals);
  setText("voilog-summary-preview", buildCurrentVoiLogSummary(totals));
}

function renderWithholdingComparison(totals) {
  const box = document.getElementById("withholding-compare-box");
  if (!box) return;
  box.replaceChildren();

  if (!totals.withholdingEnabled) {
    const p = document.createElement("div");
    p.textContent = "源泉徴収：OFF（個人クライアントからの直接依頼など、源泉徴収義務がない場合の設定です）";
    box.appendChild(p);
    return;
  }

  const line1 = document.createElement("div");
  const rateNote = totals.subtotalExclTax > 1_000_000 ? "100万円超 20.42%適用" : "10.21%";
  line1.textContent = `税抜区分記載での源泉徴収額（${rateNote}）：¥${totals.withholdingOnExcl.toLocaleString("ja-JP")} → 振込予定手取り ¥${(totals.totalInclTax - totals.withholdingOnExcl).toLocaleString("ja-JP")}`;

  const line2 = document.createElement("div");
  const strong = document.createElement("strong");
  if (totals.taxAmount > 0) {
    strong.textContent = `税込一式で源泉を引かれた場合（源泉 ¥${totals.withholdingOnIncl.toLocaleString("ja-JP")}）より 手取り +¥${totals.separateTaxSaving.toLocaleString("ja-JP")} 守れます`;
  } else {
    strong.textContent = "消費税 0% のため、税抜・税込による源泉差額は ¥0 です";
  }
  line2.appendChild(strong);
  box.append(line1, line2);
}

function renderExemptPlans() {
  const grid = document.getElementById("exempt-plans-grid");
  if (!grid) return;
  grid.replaceChildren();

  const rawBase = getInvoiceRawSubtotal();
  const plans = buildExemptFourPlans({
    baseAmount: rawBase,
    taxRatePct: state.invoice.taxRatePct,
    withholdingEnabled: state.invoice.withholdingEnabled,
    separateTaxBase: state.invoice.separateTaxBase,
    targetTakeHome: state.invoice.targetTakeHome
  });

  plans.forEach((plan) => {
    const card = document.createElement("div");
    card.className = `plan-card${state.invoice.selectedPlanId === plan.id ? " is-active" : ""}`;

    const title = document.createElement("div");
    title.className = "plan-card-title";
    title.textContent = `${plan.title}（${plan.badge}）`;

    const price = document.createElement("div");
    price.className = "plan-card-price";
    price.textContent = `手取り ¥${plan.takeHome.toLocaleString("ja-JP")}`;

    const meta = document.createElement("div");
    meta.className = "plan-card-meta";
    meta.textContent =
      `本体 ¥${plan.subtotalExclTax.toLocaleString("ja-JP")} ・ 発注者負担 ¥${plan.buyerNetCostWith70.toLocaleString("ja-JP")}`;

    const applyBtn = document.createElement("button");
    applyBtn.type = "button";
    applyBtn.className = "btn-magnetic btn-glass btn-sm";
    applyBtn.textContent = state.invoice.selectedPlanId === plan.id ? "適用中 ✓" : "この案を請求書へ反映";
    applyBtn.addEventListener("click", () => {
      state.invoice.selectedPlanId = plan.id;
      if (plan.id === "reverse_target") {
        state.invoice.adjustmentRatePct = 0;
        state.invoice.baseOverride = plan.subtotalExclTax;
      } else {
        state.invoice.adjustmentRatePct = plan.adjustmentRatePct;
        state.invoice.baseOverride = null;
      }
      renderStep2All();
      showToast(`「${plan.title}」を請求書へ反映しました`);
    });

    card.append(title, price, meta, applyBtn);
    grid.appendChild(card);
  });

  const adjDesc = state.invoice.baseOverride !== null
    ? `逆算本体額：¥${state.invoice.baseOverride.toLocaleString("ja-JP")}`
    : `現在の価格調整：${state.invoice.adjustmentRatePct}%`;
  setText("active-adjustment-label", adjDesc);
}

function renderTNumberStatus() {
  const statusEl = document.getElementById("t-number-status");
  if (!statusEl) return;
  const check = normalizeAndValidateTNumber(state.invoice.registrationNumber);
  if (!state.invoice.registrationNumber.trim()) {
    statusEl.className = "signal-chip signal-chip--warn";
    statusEl.textContent = "未入力";
  } else if (check.isValid) {
    statusEl.className = "signal-chip signal-chip--ok";
    statusEl.textContent = "T+13桁 OK";
  } else {
    statusEl.className = "signal-chip signal-chip--danger";
    statusEl.textContent = "形式要確認";
  }
}

function renderReq6Checklist() {
  const list = document.getElementById("req6-checklist");
  if (!list) return;
  list.replaceChildren();

  const checks = checkQualifiedInvoiceItems(state.invoice);
  checks.forEach((c) => {
    const item = document.createElement("div");
    item.className = `req6-item ${c.ok ? "is-ok" : "is-missing"}`;
    item.textContent = `${c.ok ? "✓" : "▲"} ${c.label}`;
    list.appendChild(item);
  });
}

/**
 * 右列の A4日本式請求書プレビュー（および印刷対象DOM）を DOM API で安全に描画する。
 */
function renderInvoicePaper(totals) {
  const isQualified = state.invoice.invoiceStatus === "qualified";
  const tCheck = normalizeAndValidateTNumber(state.invoice.registrationNumber);

  setText(
    "paper-tax-mode-note",
    isQualified
      ? "適格請求書（インボイス登録事業者・税抜区分記載）"
      : "免税事業者による区分記載請求書（報酬本体・消費税区分表記）"
  );
  setText("paper-inv-number", state.invoice.invoiceNumber || "INV-001");
  setText("paper-issue-date", state.invoice.issueDate || "--");
  setText("paper-delivery-date", state.invoice.deliveryDate || "--");
  setText("paper-due-date", state.invoice.dueDate || "--");
  setText("paper-client-name", `${state.invoice.clientName || "請求先未入力"} 御中`);
  setText("paper-subject", state.invoice.subject || "音声収録・納品分");

  setText("paper-issuer-name", state.invoice.issuerName || "発行元未入力");
  setText(
    "paper-issuer-t",
    isQualified
      ? `登録番号：${tCheck.normalized || "T+13桁未入力"}`
      : "インボイス登録：なし（免税事業者）"
  );
  setText("paper-issuer-address", state.invoice.issuerAddress || "");
  setText("paper-issuer-contact", state.invoice.issuerContact || "");
  setText("paper-payout-amount", `¥${totals.takeHome.toLocaleString("ja-JP")}`);

  // 明細テーブル
  const tbody = document.getElementById("paper-items-tbody");
  if (tbody) {
    tbody.replaceChildren();
    totals.items.forEach((it) => {
      const tr = document.createElement("tr");
      const tdDesc = document.createElement("td");
      tdDesc.textContent = it.description || "音声データ納品";
      const tdQty = document.createElement("td");
      tdQty.className = "num";
      tdQty.textContent = String(it.quantity);
      const tdUnit = document.createElement("td");
      tdUnit.textContent = it.unit;
      const tdPrice = document.createElement("td");
      tdPrice.className = "num";
      tdPrice.textContent = `¥${it.unitPrice.toLocaleString("ja-JP")}`;
      const tdAmt = document.createElement("td");
      tdAmt.className = "num";
      tdAmt.textContent = `¥${it.amount.toLocaleString("ja-JP")}`;
      tr.append(tdDesc, tdQty, tdUnit, tdPrice, tdAmt);
      tbody.appendChild(tr);
    });

    // 価格調整または目標手取り逆算がある場合は透明性のために差額行を明示する
    if (totals.adjustmentAmount !== 0) {
      const trAdj = document.createElement("tr");
      const tdDesc = document.createElement("td");
      tdDesc.textContent = state.invoice.baseOverride !== null
        ? "合意調整額（目標手取り逆算ベース反映）"
        : `インボイス経過措置 合意調整（${totals.adjustmentRatePct}%）`;
      const tdQty = document.createElement("td");
      tdQty.className = "num";
      tdQty.textContent = "1";
      const tdUnit = document.createElement("td");
      tdUnit.textContent = "式";
      const tdPrice = document.createElement("td");
      tdPrice.className = "num";
      tdPrice.textContent = `${totals.adjustmentAmount >= 0 ? "+" : "-"}¥${Math.abs(totals.adjustmentAmount).toLocaleString("ja-JP")}`;
      const tdAmt = document.createElement("td");
      tdAmt.className = "num";
      tdAmt.textContent = tdPrice.textContent;
      trAdj.append(tdDesc, tdQty, tdUnit, tdPrice, tdAmt);
      tbody.appendChild(trAdj);
    }
  }

  // 小計・消費税・源泉・振込額テーブル
  const totalsBody = document.getElementById("paper-totals-tbody");
  if (totalsBody) {
    totalsBody.replaceChildren();
    const rows = [
      ["小計（報酬本体・税抜）", `¥${totals.subtotalExclTax.toLocaleString("ja-JP")}`, false],
      [`消費税（${totals.taxRatePct}% 区分記載）`, `¥${totals.taxAmount.toLocaleString("ja-JP")}`, false],
      ["税込ご請求総額", `¥${totals.totalInclTax.toLocaleString("ja-JP")}`, false],
      [
        totals.withholdingEnabled
          ? `源泉徴収税額（${totals.separateTaxBase ? "税抜本体基準" : "税込基準"}）`
          : "源泉徴収税額（対象外）",
        totals.withholdingEnabled ? `-¥${totals.withholdingTax.toLocaleString("ja-JP")}` : "¥0",
        false
      ],
      ["差引お振込金額（手取り）", `¥${totals.takeHome.toLocaleString("ja-JP")}`, true]
    ];

    rows.forEach(([label, val, strong]) => {
      const tr = document.createElement("tr");
      if (strong) tr.className = "is-strong";
      const tdL = document.createElement("td");
      tdL.textContent = label;
      const tdR = document.createElement("td");
      tdR.className = "num";
      tdR.textContent = val;
      tr.append(tdL, tdR);
      totalsBody.appendChild(tr);
    });
  }

  setText(
    "paper-bank-box",
    `【お振込先】\n${state.invoice.bankInfo.trim() || "（お振込先口座を入力してください）"}`
  );
  setText(
    "paper-notes-box",
    `【備考】\n${state.invoice.notes.trim() || "なし"}`
  );
}

function buildCurrentVoiLogSummary(precomputedTotals = null) {
  const totals = precomputedTotals || calculateInvoiceTotals({
    items: state.invoice.items,
    adjustmentRatePct: state.invoice.adjustmentRatePct,
    baseOverride: state.invoice.baseOverride,
    taxRatePct: state.invoice.taxRatePct,
    withholdingEnabled: state.invoice.withholdingEnabled,
    separateTaxBase: state.invoice.separateTaxBase
  });
  const fileCount = state.files.length > 0
    ? state.files.length
    : (state.step1Summary.fileCount || state.invoice.items.reduce((s, it) => s + (Number(it.quantity) || 0), 0));
  const totalDurationSec = state.files.length > 0
    ? state.files.reduce((s, f) => s + (f.durationSec || 0), 0)
    : state.step1Summary.totalDurationSec;

  return formatVoiLogSummary({
    deliveryDate: state.invoice.deliveryDate || state.invoice.issueDate,
    subject: state.invoice.subject,
    fileCount,
    totalDurationSec,
    totals,
    invoiceStatus: state.invoice.invoiceStatus
  });
}

function renderDisclaimers() {
  setText("disclaimer-tax-text", LEGAL_DISCLAIMERS.taxLaw);
  setText("disclaimer-subcontract-text", LEGAL_DISCLAIMERS.subcontractLaw);
}

/* ==================== 個人情報 localStorage オプトイン＆完全消去 ==================== */

function loadOptInProfileIfEnabled() {
  try {
    if (window.localStorage.getItem(STORAGE_PII_OPTIN_KEY) !== "1") return;
    const raw = window.localStorage.getItem(STORAGE_PII_DATA_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    state.invoice.saveProfileOptIn = true;
    if (typeof parsed.issuerName === "string") state.invoice.issuerName = parsed.issuerName;
    if (typeof parsed.issuerAddress === "string") state.invoice.issuerAddress = parsed.issuerAddress;
    if (typeof parsed.issuerContact === "string") state.invoice.issuerContact = parsed.issuerContact;
    if (typeof parsed.bankInfo === "string") state.invoice.bankInfo = parsed.bankInfo;
    if (typeof parsed.registrationNumber === "string") state.invoice.registrationNumber = parsed.registrationNumber;
  } catch {
    // 破損データ・制限環境時は無視
  }
}

function persistOptInProfileIfEnabled() {
  if (!state.invoice.saveProfileOptIn) return;
  try {
    window.localStorage.setItem(STORAGE_PII_OPTIN_KEY, "1");
    window.localStorage.setItem(STORAGE_PII_DATA_KEY, JSON.stringify({
      issuerName: state.invoice.issuerName,
      issuerAddress: state.invoice.issuerAddress,
      issuerContact: state.invoice.issuerContact,
      bankInfo: state.invoice.bankInfo,
      registrationNumber: state.invoice.registrationNumber
    }));
  } catch {
    // ストレージ書込不可時は無視
  }
}

function wipeStoredProfileOnly() {
  try {
    window.localStorage.removeItem(STORAGE_PII_OPTIN_KEY);
    window.localStorage.removeItem(STORAGE_PII_DATA_KEY);
  } catch {
    // 無視
  }
}

function wipeAllPersonalData() {
  wipeStoredProfileOnly();
  state.invoice.saveProfileOptIn = false;
  state.invoice.issuerName = "";
  state.invoice.issuerAddress = "";
  state.invoice.issuerContact = "";
  state.invoice.bankInfo = "";
  state.invoice.registrationNumber = "";

  const chk = document.getElementById("chk-save-profile");
  if (chk) chk.checked = false;
  setValue("inv-issuer-name", "");
  setValue("inv-issuer-address", "");
  setValue("inv-issuer-contact", "");
  setValue("inv-bank-info", "");
  setValue("inv-t-number", "");

  renderStep2All();
  showToast("ブラウザ保存データと入力中の発行元個人情報を完全消去しました");
}

/* ==================== Mini Player（試聴バー） ==================== */

function bindPlayerControls() {
  document.getElementById("btn-play-toggle")?.addEventListener("click", () => {
    if (state.player.isPlaying) {
      pausePlayback();
    } else if (state.player.activeFileId) {
      const target = state.files.find((f) => f.id === state.player.activeFileId);
      if (target) startPlayback(target, state.player.offsetSec);
    } else if (state.files[0]) {
      playInspectedFile(state.files[0]);
    }
  });

  const volWrap = document.getElementById("bulge-volume");
  const volInput = document.getElementById("rng-volume");
  if (volInput && volWrap) {
    volInput.addEventListener("pointerdown", () => volWrap.classList.add("is-active"));
    volInput.addEventListener("pointerup", () => volWrap.classList.remove("is-active"));
    volInput.addEventListener("pointerleave", () => volWrap.classList.remove("is-active"));
    volInput.addEventListener("input", () => {
      state.player.volume = Number(volInput.value) / 100;
      if (state.player.activeGain && state.player.audioCtx) {
        state.player.activeGain.gain.setValueAtTime(state.player.volume, state.player.audioCtx.currentTime);
      }
    });
  }
}

function playInspectedFile(item) {
  if (!item || !item.channels || item.channels.length === 0) return;
  state.player.activeFileId = item.id;
  setText("player-track-title", item.fileName);
  startPlayback(item, 0);
}

function startPlayback(item, offsetSec) {
  stopSourceOnly();
  const ctx = ensureAudioContext();
  if (ctx.state === "suspended") ctx.resume().catch(() => {});

  const buf = ctx.createBuffer(item.channels.length, item.channels[0].length, item.sampleRate);
  item.channels.forEach((arr, idx) => buf.copyToChannel(arr, idx));

  const src = ctx.createBufferSource();
  src.buffer = buf;
  const gain = ctx.createGain();
  gain.gain.value = state.player.volume;
  src.connect(gain);
  gain.connect(ctx.destination);

  const dur = item.channels[0].length / item.sampleRate;
  const safeOffset = Math.max(0, Math.min(dur - 0.01, offsetSec));
  src.start(0, safeOffset);

  state.player.activeSource = src;
  state.player.activeGain = gain;
  state.player.durationSec = dur;
  state.player.offsetSec = safeOffset;
  state.player.startedAtCtx = ctx.currentTime;
  state.player.isPlaying = true;
  updatePlayerUI(true);

  src.onended = () => {
    if (state.player.activeSource === src) {
      state.player.isPlaying = false;
      state.player.offsetSec = 0;
      updatePlayerUI(false);
      updatePlayerTimeText();
    }
  };

  cancelAnimationFrame(state.player.rafId);
  const tick = () => {
    if (!state.player.isPlaying) return;
    const now = getPlaybackPosSec();
    if (now >= state.player.durationSec) {
      state.player.isPlaying = false;
      state.player.offsetSec = 0;
      updatePlayerUI(false);
      updatePlayerTimeText();
      return;
    }
    updatePlayerTimeText();
    state.player.rafId = requestAnimationFrame(tick);
  };
  state.player.rafId = requestAnimationFrame(tick);
}

function pausePlayback() {
  state.player.offsetSec = getPlaybackPosSec();
  stopSourceOnly();
  state.player.isPlaying = false;
  updatePlayerUI(false);
  updatePlayerTimeText();
}

function stopPlayback() {
  stopSourceOnly();
  state.player.isPlaying = false;
  state.player.offsetSec = 0;
  updatePlayerUI(false);
}

function stopSourceOnly() {
  cancelAnimationFrame(state.player.rafId);
  if (state.player.activeSource) {
    try {
      state.player.activeSource.onended = null;
      state.player.activeSource.stop();
    } catch {
      // 既に停止済みなら無視
    }
    state.player.activeSource = null;
  }
}

function getPlaybackPosSec() {
  if (!state.player.isPlaying || !state.player.audioCtx) return state.player.offsetSec;
  return Math.min(state.player.durationSec, state.player.offsetSec + (state.player.audioCtx.currentTime - state.player.startedAtCtx));
}

function updatePlayerUI(playing) {
  setText("btn-play-toggle", playing ? "❚❚" : "▶");
  document.getElementById("wave-bars")?.classList.toggle("is-playing", playing);
}

function updatePlayerTimeText() {
  const curr = getPlaybackPosSec();
  setText("player-time", `${formatPlayClock(curr)} / ${formatPlayClock(state.player.durationSec)}`);
}

function formatPlayClock(s) {
  const m = Math.floor(s / 60);
  const rem = (s % 60).toFixed(1).padStart(4, "0");
  return `${m}:${rem}`;
}

function ensureAudioContext() {
  if (!state.player.audioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    state.player.audioCtx = new Ctx();
  }
  return state.player.audioCtx;
}

/* ==================== 共通ヘルパー ==================== */

function toggleRadarScan(visible, text = "") {
  const banner = document.getElementById("radar-banner");
  if (!banner) return;
  banner.classList.toggle("is-visible", visible);
  if (text) setText("radar-status-text", text);
}

function addDaysIso(isoDate, days) {
  const d = new Date(`${isoDate}T00:00:00`);
  d.setDate(d.getDate() + days);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function setText(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

function setValue(id, val) {
  const el = document.getElementById(id);
  if (el) el.value = val;
}

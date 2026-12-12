// filename-linter.js — macOS特有のNFD濁点分解やWindows禁則文字を検出し、推奨納品ファイル名へ安全に整えるモジュール

/** Windowsでファイル名に使えない禁則文字と制御文字（見えない特殊記号）のパターン */
const PROHIBITED_CHARS_RE = /[\u0000-\u001f<>:"/\\|?*]/g;

/** Windowsがシステム予約名として禁止しているファイル名（拡張子なし・大文字小文字不問） */
const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/** NFD（濁点や半濁点が本体文字の後ろに分離して保存される形式）の結合文字パターン */
const COMBINING_MARK_RE = /[\u0300-\u036f\u3099\u309a]/;

/** 現場で喜ばれる推奨リネーム規則のプリセット一覧（KNOWLEDGE.md ＋α定義準拠） */
export const RECOMMENDED_PATTERNS = [
  {
    id: "project_actor_date_seq",
    label: "案件名＋活動名＋日付＋連番（王道＋α）",
    pattern: "{案件名}_{活動名}_{YYYYMMDD}_{連番01}.wav",
    sample: "新作ゲームPV_立花律_20261212_01.wav",
    why: "制作会社や編集担当が「どの案件の誰の音声か」を一目で仕分けできる、継続案件につながりやすい書き方です。"
  },
  {
    id: "chara_line",
    label: "キャラ名＋セリフ番号（ゲーム・ボイスドラマ向け）",
    pattern: "{キャラ名}_{セリフID_001}.wav",
    sample: "アリア_001.wav",
    why: "収録台本のセリフ番号と音声ファイルを1対1で照合しやすく、収録スタッフの手間を減らせます。"
  },
  {
    id: "project_actor_v1_mp3",
    label: "ラフ確認・提出版（バージョン明記例）",
    pattern: "{案件名}_{活動名}_v1.mp3",
    sample: "企業VPデモ_立花律_v1.mp3",
    why: "確認用MP3やリテイク出しの際、古いデータと混ざらないよう版数（v1/v2）を添える現場の定番です。"
  },
  {
    id: "safe_original",
    label: "元ファイル名を活かす（濁点分解・禁則修正のみ）",
    pattern: "{元の安全化名}",
    sample: "ボイス_案件_が行テスト.wav",
    why: "クライアントから独自の細かいファイル名指定がある場合、文字化けと禁止文字だけを確実に直します。"
  }
];

/**
 * 文字列の中にmacOSのNFD（文字本体＋結合濁点にバラけた状態）が含まれているかを調べる。
 * name: 検査したいファイル名 → 戻り値: { hasNfd: boolean, normalizedNfc: string, samples: string[] }
 */
export function detectNfdDecomposition(name) {
  const raw = String(name || "");
  // NFC（1つの文字として合体した標準の日本語形式）へ揃えた結果と比べる
  const normalizedNfc = raw.normalize("NFC");
  const hasNfd = raw !== normalizedNfc;
  const samples = [];

  if (hasNfd) {
    // どの文字が分解されているかを先頭から数文字だけ拾い、ユーザーが原因をすぐ見つけられるようにする
    const chars = Array.from(raw);
    for (let i = 1; i < chars.length; i += 1) {
      if (COMBINING_MARK_RE.test(chars[i])) {
        const pair = chars[i - 1] + chars[i];
        const fixed = pair.normalize("NFC");
        samples.push(`${pair}→${fixed}`);
        if (samples.length >= 4) break;
      }
    }
  }

  return { hasNfd, normalizedNfc, samples };
}

/**
 * 1本のファイル名を検査し、問題点のリスト（赤・黄の信号機）と安全修正後のファイル名を返す。
 * rawName: 元のファイル名, options: { targetExt?: string } → 戻り値: 検査結果オブジェクト
 */
export function lintFileName(rawName, options = {}) {
  const original = String(rawName || "unnamed.wav");
  const issues = [];

  // 1. NFD濁点分解の検査（Macで作ったファイル名をWindowsで開くと「か゛」と離れて化ける定番事故）
  const nfd = detectNfdDecomposition(original);
  if (nfd.hasNfd) {
    const detail = nfd.samples.length > 0 ? `（例: ${nfd.samples.join(" / ")}）` : "";
    issues.push({
      code: "nfd_decomposed",
      level: "danger",
      message: `macOSのNFD濁点分解を検出${detail}：Windowsで文字化けするためNFC統一が必要です`
    });
  }

  // NFC正規化後の文字列から本体名（stem）と拡張子（.wavなど）を安全に切り分ける
  const nfc = nfd.normalizedNfc;
  const dotIdx = nfc.lastIndexOf(".");
  let stem = dotIdx > 0 ? nfc.slice(0, dotIdx) : nfc;
  let ext = dotIdx > 0 ? nfc.slice(dotIdx + 1) : "";

  // 2. Windows禁則文字（< > : " / \ | ? * や制御文字）の検査
  if (PROHIBITED_CHARS_RE.test(nfc)) {
    issues.push({
      code: "prohibited_chars",
      level: "danger",
      message: "Windows禁則文字（? / : * < > | 等）が含まれています"
    });
  }

  // 3. 全角空白・全角アンダースコア（＿）・半角スペース混入の検査
  const hasFullwidthOrSpace = /[\u3000\uFF3F\s]/.test(stem);
  if (hasFullwidthOrSpace) {
    issues.push({
      code: "fullwidth_or_space",
      level: "warn",
      message: "全角スペース・全角「＿」または空白が含まれます（半角「_」統一を推奨）"
    });
  }

  // 4. 拡張子の表記ゆれ（.WAV / .wave など）の検査
  const lowerExt = ext.toLowerCase();
  if (ext && (ext !== lowerExt || lowerExt === "wave")) {
    issues.push({
      code: "extension_variant",
      level: "warn",
      message: `拡張子の表記ゆれ「.${ext}」を小文字「.${lowerExt === "wave" ? "wav" : lowerExt}」へ統一推奨`
    });
  }

  // 5. 末尾のドットや空白（Windows環境で自動削除されて別ファイル扱いになる罠）の検査
  if (/[.\s]$/.test(stem)) {
    issues.push({
      code: "trailing_dot_space",
      level: "warn",
      message: "拡張子の直前にドットや空白が余分に入っています"
    });
  }

  // 安全化された新しい本体名・拡張子を組み立てる
  let safeStem = stem
    .replace(PROHIBITED_CHARS_RE, "_")
    .replace(/[\u3000\uFF3F\s]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^[._]+|[._]+$/g, "");

  if (!safeStem) {
    safeStem = "voice_delivery";
  }

  // 6. Windowsシステム予約名（CON, PRN, NUL など）チェック
  if (WINDOWS_RESERVED_RE.test(safeStem)) {
    issues.push({
      code: "windows_reserved",
      level: "danger",
      message: `「${safeStem}」はWindowsで禁止されたシステム予約名です`
    });
    safeStem = `${safeStem}_file`;
  }

  // 7. 長すぎるファイル名（パス長制限対策）
  if (nfc.length > 100) {
    issues.push({
      code: "name_too_long",
      level: "warn",
      message: "ファイル名が長すぎます（100文字以内を推奨）"
    });
  }

  let safeExt = lowerExt === "wave" ? "wav" : (lowerExt || "wav");
  if (options.targetExt) {
    safeExt = String(options.targetExt).replace(/^\./, "").toLowerCase();
  }

  const fixedSafeName = `${safeStem}.${safeExt}`;
  const hasDanger = issues.some((i) => i.level === "danger");
  const hasWarn = issues.some((i) => i.level === "warn");

  return {
    rawName: original,
    normalizedNfcName: nfc,
    fixedSafeName,
    safeStem,
    safeExt,
    hasNfd: nfd.hasNfd,
    nfdSamples: nfd.samples,
    hasProhibitedChars: PROHIBITED_CHARS_RE.test(nfc),
    hasFullwidthSpace: hasFullwidthOrSpace,
    level: hasDanger ? "danger" : (hasWarn ? "warn" : "ok"),
    issues
  };
}

/**
 * 1クリックNFC正規化＋安全文字変換だけを行った文字列を返す。
 * rawName: 元のファイル名, targetExt?: 出力拡張子 → 戻り値: 安全化されたファイル名
 */
export function normalizeFileName(rawName, targetExt = null) {
  return lintFileName(rawName, { targetExt }).fixedSafeName;
}

/**
 * フォルダやファイル名パーツ（案件名・活動名など）を、禁則文字や濁点分解のない安全な文字へ整える。
 * text: 入力文字列, fallback: 空だった場合の既定値 → 戻り値: 安全化された文字列
 */
export function sanitizeNameToken(text, fallback = "voice") {
  const nfc = String(text || "").normalize("NFC");
  const cleaned = nfc
    .replace(PROHIBITED_CHARS_RE, "_")
    .replace(/[\u3000\uFF3F\s]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^[._]+|[._]+$/g, "");
  if (!cleaned) return fallback;
  return WINDOWS_RESERVED_RE.test(cleaned) ? `${cleaned}_item` : cleaned;
}

/**
 * 複数ファイルを推奨パターンまたは指定ルールに沿って一括リネームした出力予定リストを作る。
 * 同じ出力名がかぶらないように自動で連番を足す安全ガード付き。
 * files: ファイル名または検査オブジェクトの配列, rule: リネーム設定 → 戻り値: [{ originalName, safeBaseName, outputName }]
 */
export function buildRenamedFileList(files, rule = {}) {
  const {
    templateId = "project_actor_date_seq",
    projectName = "案件名",
    actorName = "立花律",
    charaName = "キャラA",
    dateStr = formatTodayYmd(),
    startIndex = 1,
    digits = 2,
    targetExt = "wav"
  } = rule;

  const safeProject = sanitizeNameToken(projectName, "案件名");
  const safeActor = sanitizeNameToken(actorName, "演者名");
  const safeChara = sanitizeNameToken(charaName, "キャラ");
  const safeDate = String(dateStr || formatTodayYmd()).replace(/[^0-9]/g, "").slice(0, 8) || formatTodayYmd();
  const safeStart = Math.max(1, Math.floor(Number(startIndex) || 1));
  const safeDigits = Math.max(2, Math.min(4, Math.floor(Number(digits) || 2)));
  const cleanTargetExt = String(targetExt || "wav").replace(/^\./, "").toLowerCase();

  const usedNames = new Set();

  return (files || []).map((item, idx) => {
    const rawName = typeof item === "string" ? item : (item.fileName || item.rawName || `take_${idx + 1}.wav`);
    const linted = lintFileName(rawName, { targetExt: cleanTargetExt });
    const seq = String(safeStart + idx).padStart(safeDigits, "0");
    const seq3 = String(safeStart + idx).padStart(Math.max(3, safeDigits), "0");

    let candidate = "";
    if (templateId === "chara_line") {
      candidate = `${safeChara}_${seq3}.${cleanTargetExt}`;
    } else if (templateId === "project_actor_v1_mp3") {
      // 音声変換ありの場合は実ファイル形式と一致させるためtargetExtを使い、複数本なら衝突しないよう連番を添える
      const suffix = files.length > 1 ? `_${seq}` : "";
      candidate = `${safeProject}_${safeActor}_v1${suffix}.${cleanTargetExt}`;
    } else if (templateId === "safe_original") {
      candidate = linted.fixedSafeName;
    } else {
      candidate = `${safeProject}_${safeActor}_${safeDate}_${seq}.${cleanTargetExt}`;
    }

    // 万一同じ名前が重なった場合は末尾に _2, _3 を足してZIP内の上書き事故を防ぐ
    let finalName = candidate.normalize("NFC");
    if (usedNames.has(finalName.toLowerCase())) {
      const dot = finalName.lastIndexOf(".");
      const b = dot > 0 ? finalName.slice(0, dot) : finalName;
      const e = dot > 0 ? finalName.slice(dot) : "";
      let n = 2;
      while (usedNames.has(`${b}_${n}${e}`.toLowerCase())) {
        n += 1;
      }
      finalName = `${b}_${n}${e}`;
    }
    usedNames.add(finalName.toLowerCase());

    return {
      originalName: rawName,
      safeBaseName: linted.fixedSafeName,
      outputName: finalName,
      hasNfd: linted.hasNfd
    };
  });
}

/**
 * 今日の日付を YYYYMMDD（例: 20261212）形式で返す。
 * date?: Date → 戻り値: 8桁文字列
 */
export function formatTodayYmd(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}${m}${d}`;
}

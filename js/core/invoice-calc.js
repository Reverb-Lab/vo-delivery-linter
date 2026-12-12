// invoice-calc.js — 消費税(10%/8%/0%)・源泉徴収(所得税法204条)・2026年10月経過措置70%控除4案・目標手取り逆算・PII除外サマリーを計算するモジュール

/** 適格請求書登録番号（T + 半角数字13桁）の検査パターン */
export const T_NUMBER_RE = /^T\d{13}$/;

/** 税理士法・下請法/独禁法に基づく必須免責文 */
export const LEGAL_DISCLAIMERS = {
  taxLaw: "本ツールは一般的な計算目安と帳票レイアウトの補助であり、個別の税務判断（税理士法）・法的助言を行うものではありません。",
  subcontractLaw: "インボイス未登録を理由とした一方的な値下げ強要は独占禁止法・下請法上問題となる場合があり、価格調整は必ず取引先との合意のもとで行ってください。"
};

/** 個人事業者の3割特例・経過措置70%控除のわかりやすい補足情報 */
export const TAX_REFORM_NOTES = {
  transitional70: "令和8年度税制改正により、2026年10月1日〜2028年9月30日の期間、免税事業者からの仕入税額控除の経過措置は「70%控除（発注者側の実質消費税負担＋3%相当）」となります（旧予定の50%から変更）。",
  thirtyPctSpecial: "個人事業者がインボイス登録した場合の経過措置として、2027年・2028年分（令和9・10年分）については納付税額を売上税額の3割とする「3割特例」の適用対象となる場合があります（適用要件は国税庁公式案内または税理士へご確認ください）。"
};

/**
 * T番号入力のゆれ（全角Ｔや全角数字、ハイフン混入など）を半角に整え、有効な T+13桁 かどうか検証する。
 * raw: 入力された登録番号 → 戻り値: { normalized, isValid }
 */
export function normalizeAndValidateTNumber(raw) {
  const half = String(raw || "")
    .trim()
    .replace(/[Ａ-Ｚａ-ｚ０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
    .replace(/[-\s]/g, "")
    .toUpperCase();
  return {
    normalized: half,
    isValid: T_NUMBER_RE.test(half)
  };
}

/**
 * 所得税法204条に基づく源泉徴収税額（復興特別所得税含む 10.21% / 100万円超部分 20.42%）を計算する。
 * 1円未満は切り捨てる（Math.floor）。
 * baseAmount: 源泉計算の基準額（税抜報酬または税込額） → 戻り値: 源泉徴収税額（整数円）
 */
export function calcWithholdingTax(baseAmount) {
  const base = Math.max(0, Math.floor(Number(baseAmount) || 0));
  if (base <= 0) return 0;
  if (base <= 1_000_000) {
    return Math.floor(base * 0.1021);
  }
  // 1回あたりの支払金額が100万円を超える部分に対しては 20.42% を掛け、100万円までの 102,100円を足す
  return Math.floor((base - 1_000_000) * 0.2042 + 102_100);
}

/**
 * 請求書の明細行・消費税率・調整率・源泉徴収の有無から、合計金額と税抜区分記載による手取り差額を算出する。
 * params: { items, rawBaseOverride?, adjustmentRatePct?, baseOverride?, taxRatePct?, withholdingEnabled?, separateTaxBase? } → 戻り値: 集計結果オブジェクト
 */
export function calculateInvoiceTotals({
  items = [],
  rawBaseOverride = null,
  adjustmentRatePct = 0,
  baseOverride = null,
  taxRatePct = 10,
  withholdingEnabled = true,
  separateTaxBase = true
} = {}) {
  const normalizedItems = (items || []).map((item) => {
    const qty = Math.max(0, Number(item.quantity) || 0);
    const unitPrice = Math.max(0, Math.round(Number(item.unitPrice) || 0));
    const amount = Math.round(qty * unitPrice);
    return {
      description: String(item.description || "").trim(),
      quantity: qty,
      unit: String(item.unit || "本").trim() || "本",
      unitPrice,
      amount
    };
  });

  const computedRawSubtotal = normalizedItems.reduce((sum, it) => sum + it.amount, 0);
  const rawSubtotal = rawBaseOverride !== null && rawBaseOverride !== undefined
    ? Math.max(0, Math.round(Number(rawBaseOverride) || 0))
    : computedRawSubtotal;

  // 価格調整（0%, -1.5%, -3.0% または目標手取り逆算ベース）を反映した税抜小計を決める
  const adjPct = Number(adjustmentRatePct) || 0;
  let subtotalExclTax = rawSubtotal;
  let adjustmentAmount = 0;

  if (baseOverride !== null && baseOverride !== undefined && Number.isFinite(Number(baseOverride))) {
    subtotalExclTax = Math.max(0, Math.round(Number(baseOverride)));
    adjustmentAmount = subtotalExclTax - rawSubtotal;
  } else if (adjPct !== 0) {
    adjustmentAmount = Math.round(rawSubtotal * (adjPct / 100));
    subtotalExclTax = Math.max(0, rawSubtotal + adjustmentAmount);
  }

  const safeTaxRate = Math.max(0, Number(taxRatePct) || 0);
  const taxAmount = Math.floor(subtotalExclTax * (safeTaxRate / 100));
  const totalInclTax = subtotalExclTax + taxAmount;

  // 税抜区分記載ありなら報酬本体(subtotalExclTax)のみ、税込一式扱いなら合計(totalInclTax)に源泉率を掛ける
  const withholdingOnExcl = withholdingEnabled ? calcWithholdingTax(subtotalExclTax) : 0;
  const withholdingOnIncl = withholdingEnabled ? calcWithholdingTax(totalInclTax) : 0;
  const withholdingTax = separateTaxBase ? withholdingOnExcl : withholdingOnIncl;

  const takeHome = totalInclTax - withholdingTax;
  const takeHomeIfTaxIncluded = totalInclTax - withholdingOnIncl;
  const separateTaxSaving = withholdingEnabled
    ? Math.max(0, withholdingOnIncl - withholdingOnExcl)
    : 0;

  // 発注者が免税事業者に支払う場合の経過措置70%控除（2026年10月〜2028年9月）における実質負担額
  const buyerCredit70 = Math.floor(taxAmount * 0.70);
  const buyerNetCostWith70 = totalInclTax - buyerCredit70;

  return {
    items: normalizedItems,
    rawSubtotal,
    adjustmentRatePct: adjPct,
    adjustmentAmount,
    subtotalExclTax,
    taxRatePct: safeTaxRate,
    taxAmount,
    totalInclTax,
    withholdingEnabled: Boolean(withholdingEnabled),
    separateTaxBase: Boolean(separateTaxBase),
    withholdingTax,
    withholdingOnExcl,
    withholdingOnIncl,
    takeHome,
    takeHomeIfTaxIncluded,
    separateTaxSaving,
    buyerCredit70,
    buyerNetCostWith70
  };
}

/**
 * 「目標の手取り額（振込入金額）」から必要な請求本体金額（税抜報酬）を1円単位で逆算する。
 * 単調増加する関数に対して二分探索（辞書を半分ずつ開いて目的のページを当てる方法）で最小の整数本体額を求める。
 * targetTakeHome: 希望の手取り円額, options: { taxRatePct, withholdingEnabled, separateTaxBase } → 戻り値: 逆算された本体金額（整数円）
 */
export function solveBaseForTargetTakeHome(targetTakeHome, {
  taxRatePct = 10,
  withholdingEnabled = true,
  separateTaxBase = true
} = {}) {
  const target = Math.max(0, Math.round(Number(targetTakeHome) || 0));
  if (target === 0) return 0;

  // どんな税率・源泉設定でも、本体金額の1.4倍あれば確実に目標手取り以上になる
  let low = 0;
  let high = Math.max(100, Math.ceil(target * 1.4) + 100);

  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    const res = calculateInvoiceTotals({
      rawBaseOverride: mid,
      taxRatePct,
      withholdingEnabled,
      separateTaxBase
    });
    if (res.takeHome >= target) {
      high = mid;
    } else {
      low = mid + 1;
    }
  }
  return low;
}

/**
 * 免税事業者（未登録）選択時に、令和8年度税制改正（2026年10月〜：経過措置70%控除・実質負担増+3%）に準拠した
 * 4つの価格パターンを並べて比較データを作る。
 * params: { baseAmount, taxRatePct, withholdingEnabled, separateTaxBase, targetTakeHome } → 戻り値: 4案配列
 */
export function buildExemptFourPlans({
  baseAmount = 10000,
  taxRatePct = 10,
  withholdingEnabled = true,
  separateTaxBase = true,
  targetTakeHome = null
} = {}) {
  const base = Math.max(0, Math.round(Number(baseAmount) || 0));
  const goalTakeHome = targetTakeHome !== null && targetTakeHome !== undefined && Number(targetTakeHome) > 0
    ? Math.round(Number(targetTakeHome))
    : base;

  // 課税事業者へ発注した場合の発注者実質コスト（税抜本体と一致）を比較のモノサシにする
  const specs = [
    {
      id: "as_is",
      title: "① 10%そのまま請求",
      badge: "調整 0%",
      description: "契約どおり満額請求（税抜区分記載で手取り保護）",
      adjustmentRatePct: 0,
      baseOverride: null
    },
    {
      id: "split_half",
      title: "② 負担増3%を折半",
      badge: "調整 -1.5%",
      description: "発注者の控除減少分(3%)を双方で半分ずつ分け合う交渉案",
      adjustmentRatePct: -1.5,
      baseOverride: null
    },
    {
      id: "full_absorb",
      title: "③ 負担増分を調整",
      badge: "調整 -3.0%",
      description: "経過措置70%控除による発注者負担増(+3%)相当を調整",
      adjustmentRatePct: -3.0,
      baseOverride: null
    },
    {
      id: "reverse_target",
      title: "④ 目標手取りから逆算",
      badge: `目標 ¥${goalTakeHome.toLocaleString("ja-JP")}`,
      description: "消費税と源泉徴収を差し引いた最終入金額から逆算",
      adjustmentRatePct: 0,
      baseOverride: solveBaseForTargetTakeHome(goalTakeHome, {
        taxRatePct,
        withholdingEnabled,
        separateTaxBase
      })
    }
  ];

  return specs.map((plan) => {
    const totals = calculateInvoiceTotals({
      rawBaseOverride: base,
      adjustmentRatePct: plan.adjustmentRatePct,
      baseOverride: plan.baseOverride,
      taxRatePct,
      withholdingEnabled,
      separateTaxBase
    });
    const clientExtraVsQualified = totals.buyerNetCostWith70 - base;
    return {
      ...plan,
      ...totals,
      clientExtraVsQualified
    };
  });
}

/**
 * 適格請求書（インボイス）の必須6項目が画面の入力状態で揃っているかを点検する。
 * invoiceState: 請求書状態オブジェクト → 戻り値: Array<{ id, label, ok }>
 */
export function checkQualifiedInvoiceItems(invoiceState) {
  const tCheck = normalizeAndValidateTNumber(invoiceState.registrationNumber);
  const hasItems = (invoiceState.items || []).some((it) => String(it.description || "").trim().length > 0 && Number(it.quantity) > 0);
  const hasDate = Boolean(String(invoiceState.issueDate || "").trim());
  const hasClient = Boolean(String(invoiceState.clientName || "").trim());
  const hasIssuerAndT = Boolean(String(invoiceState.issuerName || "").trim()) &&
    (invoiceState.invoiceStatus === "qualified" ? tCheck.isValid : true);
  const hasTaxRateAndBase = Number.isFinite(Number(invoiceState.taxRatePct));

  return [
    {
      id: "issuer_t",
      label: invoiceState.invoiceStatus === "qualified" ? "1. 発行者名＆登録番号(T+13桁)" : "1. 発行者氏名・屋号",
      ok: hasIssuerAndT
    },
    { id: "date", label: "2. 取引年月日（請求・納品日）", ok: hasDate },
    { id: "items", label: "3. 取引内容（納品明細・件数）", ok: hasItems },
    { id: "rate_base", label: "4. 税率ごとの対価の額・税率", ok: hasTaxRateAndBase },
    { id: "tax_amount", label: "5. 消費税額等の区分表示", ok: true },
    { id: "client", label: "6. 請求先事業者名（宛名）", ok: hasClient }
  ];
}

/**
 * 秒数を「0:10」または「1分25秒」形式の読みやすい尺文字列へ整える。
 * sec: 合計秒数 → 戻り値: 文字列
 */
export function formatDurationLabel(sec) {
  const total = Math.max(0, Math.round(Number(sec) || 0));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/**
 * ぼいログ（VoiLog）等への貼り付け用に、住所・振込先口座・本名・T番号などの個人情報(PII)を自動除外した
 * 1行の収支サマリー文字列を生成する。
 * summaryInput: { deliveryDate, subject, fileCount, totalDurationSec, totals, invoiceStatus } → 戻り値: 1行文字列
 */
export function formatVoiLogSummary({
  deliveryDate = "",
  subject = "音声収録納品",
  fileCount = 0,
  totalDurationSec = 0,
  totals,
  invoiceStatus = "exempt"
}) {
  // 改行や制御文字を落として安全な1行テキストに整える（PIIフィールドはそもそも引数から一切参照しない）
  const cleanDate = String(deliveryDate || "").replace(/[\r\n]/g, "").trim() || "日付未定";
  const cleanSubject = String(subject || "音声収録納品").replace(/[\r\n\t]+/g, " ").trim().slice(0, 60);
  const count = Math.max(0, Math.floor(Number(fileCount) || 0));
  const dur = formatDurationLabel(totalDurationSec);

  const safeTotals = totals || calculateInvoiceTotals();
  const baseStr = `¥${safeTotals.subtotalExclTax.toLocaleString("ja-JP")}`;
  const taxStr = `¥${safeTotals.taxAmount.toLocaleString("ja-JP")}`;
  const whStr = `¥${safeTotals.withholdingTax.toLocaleString("ja-JP")}`;
  const netStr = `¥${safeTotals.takeHome.toLocaleString("ja-JP")}`;

  const statusLabel = invoiceStatus === "qualified" ? "課税(適格)" : "免税";
  const sepLabel = safeTotals.separateTaxBase ? "税抜区分" : "税込基準";

  return `${cleanDate} | ${cleanSubject} (${count}本 / ${dur}) | 本体 ${baseStr} + 税 ${taxStr} - 源泉 ${whStr} = 手取り ${netStr} [${statusLabel}・${sepLabel}]`;
}

// zip-writer.js — 外部ライブラリゼロの純JS製Store ZIP作成モジュール（IEEE 802.3 CRC-32 ＆ UTF-8文字化け防止フラグ 0x0800 付き）

const textEncoder = new TextEncoder();

/**
 * CRC-32（データの壊れや欠けを見抜く検算コード）用の256項目テーブルを初回だけ作る。
 */
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      // IEEE 802.3 標準多項式 0xEDB88320
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

/**
 * バイト配列に対して正確な IEEE 802.3 CRC-32 検算値を計算する。
 * bytes: Uint8Array → 戻り値: 32ビット符号なし整数
 */
export function computeCrc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * JSのDateオブジェクトをZIP仕様のMS-DOS日時（時刻2バイト＋日付2バイト）へ変換する。
 * date: Date → 戻り値: { dosTime, dosDate }
 */
function toDosDateTime(date = new Date()) {
  const year = Math.max(1980, date.getFullYear());
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = Math.floor(date.getSeconds() / 2);

  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

/**
 * 複数のファイルを無圧縮（Store方式）の標準ZIPアーカイブへまとめる。
 * UTF-8フラグ（0x0800）をローカルヘッダとセントラルディレクトリの両方に立てることで、
 * 日本語ファイル名がWindowsでもMacでも文字化けせずそのまま解凍できるようになる。
 * entries: [{ name: string, data: Uint8Array | ArrayBuffer, modifiedAt?: Date }] → 戻り値: Uint8Array
 */
export function buildStoreZip(entries) {
  const prepared = [];
  let localTotalSize = 0;
  let centralTotalSize = 0;

  // 1. 先に各ファイルのUTF-8ファイル名・バイト配列・CRC-32を準備し、全体の長さを計算する
  for (const entry of entries || []) {
    const cleanName = String(entry.name || "file.wav").replace(/^\/+/, "").normalize("NFC");
    const nameBytes = textEncoder.encode(cleanName);
    const dataBytes = entry.data instanceof Uint8Array
      ? entry.data
      : new Uint8Array(entry.data);
    const crc = computeCrc32(dataBytes);
    const { dosTime, dosDate } = toDosDateTime(entry.modifiedAt || new Date());

    prepared.push({
      nameBytes,
      dataBytes,
      crc,
      dosTime,
      dosDate,
      localHeaderOffset: localTotalSize
    });

    localTotalSize += 30 + nameBytes.length + dataBytes.length;
    centralTotalSize += 46 + nameBytes.length;
  }

  // End of Central Directory (末尾の総まとめ目次) は固定 22 バイト
  const eocdSize = 22;
  const out = new Uint8Array(localTotalSize + centralTotalSize + eocdSize);
  const view = new DataView(out.buffer);
  let pos = 0;

  // 2. 各ファイルの「ローカルヘッダ（30B＋名前）＋音声本体データ」を順に並べる
  for (const item of prepared) {
    view.setUint32(pos, 0x04034b50, true); // Local file header シグネチャ
    view.setUint16(pos + 4, 20, true);      // 展開に必要なバージョン (2.0)
    view.setUint16(pos + 6, 0x0800, true);  // UTF-8言語エンコードフラグ (bit 11)
    view.setUint16(pos + 8, 0, true);       // 圧縮方式 0 = Store (無圧縮で高速・劣化ゼロ)
    view.setUint16(pos + 10, item.dosTime, true);
    view.setUint16(pos + 12, item.dosDate, true);
    view.setUint32(pos + 14, item.crc, true);
    view.setUint32(pos + 18, item.dataBytes.length, true);
    view.setUint32(pos + 22, item.dataBytes.length, true);
    view.setUint16(pos + 26, item.nameBytes.length, true);
    view.setUint16(pos + 28, 0, true);      // Extra field長
    pos += 30;

    out.set(item.nameBytes, pos);
    pos += item.nameBytes.length;

    out.set(item.dataBytes, pos);
    pos += item.dataBytes.length;
  }

  const centralDirOffset = pos;

  // 3. ファイル全体の案内目次（Central Directory）を末尾に書く
  for (const item of prepared) {
    view.setUint32(pos, 0x02014b50, true); // Central directory header シグネチャ
    view.setUint16(pos + 4, 0x0314, true);  // 作成元OS(Unix=3) + ver 2.0
    view.setUint16(pos + 6, 20, true);      // 展開に必要なバージョン (2.0)
    view.setUint16(pos + 8, 0x0800, true);  // UTF-8フラグ (bit 11)
    view.setUint16(pos + 10, 0, true);      // 圧縮方式 = Store
    view.setUint16(pos + 12, item.dosTime, true);
    view.setUint16(pos + 14, item.dosDate, true);
    view.setUint32(pos + 16, item.crc, true);
    view.setUint32(pos + 20, item.dataBytes.length, true);
    view.setUint32(pos + 24, item.dataBytes.length, true);
    view.setUint16(pos + 28, item.nameBytes.length, true);
    view.setUint16(pos + 30, 0, true);      // Extra field長
    view.setUint16(pos + 32, 0, true);      // コメント長
    view.setUint16(pos + 34, 0, true);      // ディスク番号
    view.setUint16(pos + 36, 0, true);      // 内部ファイル属性
    view.setUint32(pos + 38, 0, true);      // 外部ファイル属性
    view.setUint32(pos + 42, item.localHeaderOffset, true);
    pos += 46;

    out.set(item.nameBytes, pos);
    pos += item.nameBytes.length;
  }

  // 4. 目次の終わり（End of Central Directory）を書いてZIPファイルを閉じる
  view.setUint32(pos, 0x06054b50, true);
  view.setUint16(pos + 4, 0, true);
  view.setUint16(pos + 6, 0, true);
  view.setUint16(pos + 8, prepared.length, true);
  view.setUint16(pos + 10, prepared.length, true);
  view.setUint32(pos + 12, centralTotalSize, true);
  view.setUint32(pos + 16, centralDirOffset, true);
  view.setUint16(pos + 20, 0, true);

  return out;
}

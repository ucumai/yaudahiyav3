import { TransaksiBKU } from '../types';

/**
 * Menormalkan spasi berlebih agar pencocokan nomor bukti & pengecualian selalu konsisten.
 */
export function normalizeBkuText(text?: string | null): string {
  return String(text || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Mengecek apakah nomor bukti merupakan nomor BNU resmi (misal BNU01, BNU-01, BNU 12).
 */
export function hasOfficialBnuNumber(noBukti?: string | null): boolean {
  const norm = normalizeBkuText(noBukti);
  if (!norm || norm === '-' || norm === '0') return false;
  return /\bBNU\s*[-/]?\s*\d+\b/i.test(norm);
}

/**
 * Mengecek apakah nomor bukti berasal dari unggah RKAS langsung (RKAS-001)
 * agar tidak dianggap sebagai transaksi tanpa BNU.
 */
export function isRkasSyntheticNoBukti(noBukti?: string | null): boolean {
  const norm = normalizeBkuText(noBukti);
  return /^RKAS-\d+$/i.test(norm);
}

/**
 * Daftar pengecualian resmi (whitelist) untuk transaksi tanpa nomor BNU
 * yang TETAP harus ditampilkan di tabel BKU:
 * - Saldo Awal (Bank / Tunai / Kas)
 * - Saldo Bank / Saldo Tunai
 * - Bunga Bank / Jasa Giro
 * - Pajak Bunga
 * - Penerimaan / Transfer / Pencairan Dana BOSP (atau BOS / SiLPA)
 */
export function isWhitelistedNonBnuEntry(text?: string | null): boolean {
  const norm = normalizeBkuText(text);
  if (!norm) return false;

  if (/\bsaldo\s*(?:awal|bank|tunai|kas)\b/i.test(norm)) {
    return true;
  }

  if (/\bbunga\s+bank\b/i.test(norm) || /\bpajak\s+bunga\b/i.test(norm) || /\bjasa\s+giro\b/i.test(norm)) {
    return true;
  }

  if (
    /\b(?:terima|penerimaan|pencairan|transfer|masuk|penyaluran)\s+(?:dana\s+)?(?:bos|bosp|bop|silpa|tahap\s*[123]|reguler|afirmasi|kinerja)\b/i.test(
      norm
    ) ||
    /\b(?:dana\s+bos|dana\s+bosp|bosp\s+reguler|bosp\s+kinerja|bosp\s+afirmasi|silpa)\b/i.test(norm)
  ) {
    return true;
  }

  return false;
}

/**
 * Mendeteksi baris kas masuk (Pemasukan) yang sah pada BKU:
 * Saldo Awal/Bank/Tunai, Penerimaan/Transfer Dana BOSP/SiLPA, dan Bunga Bank.
 * (Pajak Bunga tetap masuk pengecualian tabel sebagai Pengeluaran bank, bukan Pemasukan.)
 */
export function isLegitimateBkuPemasukan(text?: string | null): boolean {
  const norm = normalizeBkuText(text);
  if (!norm) return false;
  if (/\bpajak\s+bunga\b/i.test(norm)) return false;
  return isWhitelistedNonBnuEntry(norm);
}

/**
 * ATURAN TUNGGAL (1 LAPISAN) BERBASIS NO. BNU:
 * 1. Jika memiliki No. BNU resmi (atau kode RKAS-xxx dari mode RKAS langsung) -> transaksi sah (bukan pajak).
 * 2. Jika TIDAK memiliki No. BNU:
 *    - Bila termasuk daftar pengecualian resmi (Saldo Awal/Bank/Tunai, Bunga Bank, Pajak Bunga, Dana BOSP/SiLPA) -> sah (tetap tampilkan).
 *    - Selain itu -> dikategorikan sebagai transaksi pungut/bayar pajak.
 */
export function isNonBnuTaxOrUnwantedEntry(noBukti?: string | null, text?: string | null): boolean {
  if (hasOfficialBnuNumber(noBukti) || isRkasSyntheticNoBukti(noBukti)) {
    return false;
  }

  if (isWhitelistedNonBnuEntry(text)) {
    return false;
  }

  return true;
}

/**
 * Mengecek apakah sebuah baris BKU Pemasukan bukan penerimaan dana resmi sekolah / bunga bank.
 */
export function isUnwantedPemasukanEntry(text?: string | null): boolean {
  const norm = normalizeBkuText(text);
  if (!norm) return false;
  return !isLegitimateBkuPemasukan(norm);
}

/**
 * Menentukan apakah baris pajak/non-BNU merupakan pemasukan pajak (Terima/Pungut/Potong Pajak)
 * vs pengeluaran pajak (Setor/Bayar Pajak).
 */
export function isTaxPemasukanEntry(text?: string | null): boolean {
  const norm = normalizeBkuText(text);
  if (!norm) return false;
  if (/^(?:setor|setoran|bayar|pembayaran)\b/i.test(norm)) {
    return false;
  }
  return (
    /^(?:terima|pungut|pemungutan|potong|pemotongan)\b/i.test(norm) ||
    /\b(?:terima\s+(?:ppn|pph|pajak|pembelian|pelaksanaan|pemeliharaan|pengadaan)|pungut\s+pajak|pemungutan\s+pajak)\b/i.test(norm)
  );
}

/**
 * Mengecek apakah sebuah objek TransaksiBKU pada tabel terdeteksi sebagai pungut/bayar pajak
 * berdasarkan aturan tunggal 1 lapis berbasis No. BNU & pengecualian resmi.
 */
export function isTaxOrNonSpendingTransaction(tx: TransaksiBKU): boolean {
  if (!tx) return false;

  if (hasOfficialBnuNumber(tx.no_bku) || isRkasSyntheticNoBukti(tx.no_bku)) {
    return false;
  }

  const combinedTexts = normalizeBkuText(
    [tx.keterangan, ...(tx.rincian_barang || []).map((r) => r.uraian_barang)].filter(Boolean).join(' ')
  );

  if (tx.tipe_transaksi === 'Pemasukan') {
    return !isLegitimateBkuPemasukan(combinedTexts);
  }

  return !isWhitelistedNonBnuEntry(combinedTexts);
}

/**
 * Menghitung jumlah transaksi pungut/bayar pajak (tanpa No. BNU di luar pengecualian) pada tabel BKU.
 */
export function countDetectedTaxEntries(transactions: TransaksiBKU[]): {
  transactionCount: number;
  subItemCount: number;
  totalCount: number;
} {
  let transactionCount = 0;

  for (const tx of transactions || []) {
    if (isTaxOrNonSpendingTransaction(tx)) {
      transactionCount++;
    }
  }

  return {
    transactionCount,
    subItemCount: 0,
    totalCount: transactionCount
  };
}

/**
 * Menghapus seluruh transaksi yang tidak memiliki No. BNU (di luar pengecualian resmi)
 * dari daftar TransaksiBKU.
 */
export function stripTaxEntriesFromTransactions(transactions: TransaksiBKU[]): TransaksiBKU[] {
  return (transactions || []).filter((tx) => !isTaxOrNonSpendingTransaction(tx));
}

import { TransaksiBKU } from '../types';

/**
 * Menormalkan spasi berlebih (termasuk spasi ganda seperti "Terima  Pembelian")
 * agar pencocokan pola BKU selalu konsisten.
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
 * agar tidak dianggap sebagai baris pajak tanpa BNU.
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
 * - Penerimaan / Terima / Transfer / Pencairan Dana BOSP (atau BOS / SiLPA)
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
 * (Catatan: Pajak Bunga tetap dipertahankan di tabel sebagai Pengeluaran bank, bukan Pemasukan.)
 */
export function isLegitimateBkuPemasukan(text?: string | null): boolean {
  const norm = normalizeBkuText(text);
  if (!norm) return false;
  if (/\bpajak\s+bunga\b/i.test(norm)) return false;
  return isWhitelistedNonBnuEntry(norm);
}

/**
 * Mendeteksi baris BKU yang secara eksplisit merupakan pungutan/penerimaan/setoran pajak pembelanjaan:
 * - "Terima Pembelian...", "Setor Pembelian..."
 * - "Setor Penyiapan...", "Terima/Setor Pelaksanaan..."
 * - "Terima Pemeliharaan...", "Terima/Setor Pengadaan..."
 * - "Pungut/Pemungutan/Potong/Terima/Setor Pajak/PPN/PPh/PB1..."
 *
 * Catatan: "Bunga Bank" dan "Pajak Bunga" dikecualikan agar tetap tampil di tabel.
 */
export function isTaxOrNonSpendingBkuLine(text?: string | null): boolean {
  const norm = normalizeBkuText(text);
  if (!norm) return false;

  // Pengecualian eksplisit sesuai kebutuhan: tetap tampilkan di tabel
  if (isWhitelistedNonBnuEntry(norm)) {
    return false;
  }

  // 1. Awalan khas baris pungut/terima/setor pajak di BKU ARKAS
  if (
    /^(?:terima|setor|pungut|pemungutan|potong|pemotongan|bayar|setoran)\s+(?:pembelian|penyiapan|pelaksanaan|pemeliharaan|pengadaan|belanja|pembayaran|penyusunan|pengelolaan|penerimaan|pajak|ppn|pph|pb1|retribusi)\b/i.test(
      norm
    )
  ) {
    return true;
  }

  // 2. Frasa pungut/terima/setor/potong pajak di mana pun dalam uraian
  if (
    /\b(?:terima|setor|pungut|pemungutan|potong|pemotongan|bayar|setoran)\s+(?:pajak|ppn|pph(?:\s*(?:pasal\s*)?\d+)?|pb1|pajak\s+(?:daerah|restoran|barang|jasa|pembelian|belanja|pemeliharaan|pengadaan))\b/i.test(
      norm
    )
  ) {
    return true;
  }

  // 3. Variasi terbalik atau kode pajak eksplisit saat diawali kata terima/setor/pungut/potong
  if (
    /^(?:terima|setor|pungut|pemungutan|potong|pemotongan)\b/i.test(norm) &&
    /\b(?:ppn|pph|pajak|pb1|restoran|pasal\s*2[123]|pasal\s*4|ntpn)\b/i.test(norm)
  ) {
    return true;
  }

  return false;
}

/**
 * Mengecek apakah sebuah baris/transaksi BKU dikategorikan sebagai pungut/setor pajak
 * berdasarkan kata kunci ATAU karena tidak memiliki nomor BNU (di luar whitelist resmi).
 */
export function isNonBnuTaxOrUnwantedEntry(noBukti?: string | null, text?: string | null): boolean {
  const normText = normalizeBkuText(text);

  // Whitelist resmi (Saldo Bank, Saldo Tunai, Bunga Bank, Pajak Bunga, Saldo Awal, Dana BOSP/SiLPA) selalu aman
  if (isWhitelistedNonBnuEntry(normText)) {
    return false;
  }

  // Jika teksnya cocok pola eksplisit pajak/non-belanja
  if (isTaxOrNonSpendingBkuLine(normText)) {
    return true;
  }

  // Jika tidak memiliki nomor BNU asli (dan bukan kode RKAS-xxx dari mode RKAS-only) -> kategorikan pungut/setor pajak
  if (!hasOfficialBnuNumber(noBukti) && !isRkasSyntheticNoBukti(noBukti)) {
    return true;
  }

  return false;
}

/**
 * Mengecek apakah sebuah baris BKU Pemasukan bukan penerimaan dana resmi sekolah / bunga bank.
 */
export function isUnwantedPemasukanEntry(text?: string | null): boolean {
  const norm = normalizeBkuText(text);
  if (!norm) return false;
  if (isLegitimateBkuPemasukan(norm)) return false;
  if (isTaxOrNonSpendingBkuLine(norm)) return true;
  if (/^(?:terima|setor|pungut|pemungutan|potong|pemotongan)\b/i.test(norm)) {
    return true;
  }
  return false;
}

/**
 * Mengecek apakah sebuah objek TransaksiBKU pada tabel terdeteksi sebagai transaksi pungut/setor pajak.
 */
export function isTaxOrNonSpendingTransaction(tx: TransaksiBKU): boolean {
  if (!tx) return false;
  const combinedTexts = normalizeBkuText(
    [tx.keterangan, ...(tx.rincian_barang || []).map((r) => r.uraian_barang)].filter(Boolean).join(' ')
  );

  // Whitelist resmi selalu dipertahankan
  if (isWhitelistedNonBnuEntry(combinedTexts)) {
    return false;
  }

  if (tx.tipe_transaksi === 'Pemasukan') {
    return !isLegitimateBkuPemasukan(combinedTexts);
  }

  if (isTaxOrNonSpendingBkuLine(tx.keterangan)) {
    return true;
  }

  if (
    (tx.rincian_barang || []).length > 0 &&
    (tx.rincian_barang || []).every((r) => isTaxOrNonSpendingBkuLine(r.uraian_barang))
  ) {
    return true;
  }

  // Transaksi hasil ekstrak BKU yang tidak memiliki nomor BNU dan di luar whitelist
  if (!hasOfficialBnuNumber(tx.no_bku) && !isRkasSyntheticNoBukti(tx.no_bku)) {
    return true;
  }

  return false;
}

/**
 * Menghitung jumlah transaksi & sub-item pajak yang terdeteksi pada daftar transaksi BKU.
 */
export function countDetectedTaxEntries(transactions: TransaksiBKU[]): {
  transactionCount: number;
  subItemCount: number;
  totalCount: number;
} {
  let transactionCount = 0;
  let subItemCount = 0;

  for (const tx of transactions || []) {
    if (isTaxOrNonSpendingTransaction(tx)) {
      transactionCount++;
    } else if (Array.isArray(tx.rincian_barang)) {
      for (const child of tx.rincian_barang) {
        if (isTaxOrNonSpendingBkuLine(child.uraian_barang)) {
          subItemCount++;
        }
      }
    }
  }

  return {
    transactionCount,
    subItemCount,
    totalCount: transactionCount + subItemCount
  };
}

/**
 * Menghapus seluruh transaksi dan sub-item pajak dari daftar TransaksiBKU
 * serta menghitung ulang total nominal transaksi induk yang tersisa.
 */
export function stripTaxEntriesFromTransactions(transactions: TransaksiBKU[]): TransaksiBKU[] {
  const cleaned: TransaksiBKU[] = [];

  for (const tx of transactions || []) {
    if (isTaxOrNonSpendingTransaction(tx)) {
      continue;
    }

    const originalChildren = Array.isArray(tx.rincian_barang) ? tx.rincian_barang : [];
    const remainingChildren = originalChildren.filter((child) => !isTaxOrNonSpendingBkuLine(child.uraian_barang));

    if (originalChildren.length > 0 && remainingChildren.length === 0) {
      continue;
    }

    if (remainingChildren.length !== originalChildren.length) {
      const sumChild = remainingChildren.reduce((acc, curr) => acc + (curr.jumlah_transaksi || 0), 0);
      cleaned.push({
        ...tx,
        rincian_barang: remainingChildren,
        total_pengeluaran_bku: tx.tipe_transaksi === 'Pengeluaran' ? sumChild : tx.total_pengeluaran_bku,
        total_pemasukan_bku: tx.tipe_transaksi === 'Pemasukan' ? sumChild : tx.total_pemasukan_bku
      });
    } else {
      cleaned.push(tx);
    }
  }

  return cleaned;
}

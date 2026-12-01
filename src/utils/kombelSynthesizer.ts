export interface KombelMateriResponse {
  success: boolean;
  isFallback?: boolean;
  judulResmi: string;
  deskripsi: string;
  tujuan: string[];
  materiLengkap: string;
  ringkasanMateri: string;
  notula: {
    pembukaan: string;
    isiMateri: string;
    penutup: string;
  };
}

export interface KombelNotulaResponse {
  success: boolean;
  isFallback?: boolean;
  isEmpty?: boolean;
  message?: string;
  pembukaan: string;
  isiMateri: string;
  penutup: string;
}

/**
 * Membersihkan simbol Markdown (#, **, *, ---) pada naskah materi pembinaan
 * agar tampilan pratinjau, cetak, dan ekspor Word bersih sesuai tata naskah dinas.
 */
export function sanitizeKombelMateriText(text: string): string {
  if (!text) return '';
  const cleanedLines = text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((line) => !/^\s*([-*_])\1{2,}\s*$/.test(line))
    .map((line) => {
      let l = line
        // Hapus tanda heading Markdown (#, ##, ###, dst) di awal atau akhir baris
        .replace(/^\s*#{1,6}\s*/g, '')
        .replace(/\s+#{1,6}\s*$/g, '')
        // Ubah bullet asterisk (* item) menjadi bullet rapi (• item) sebelum menghapus sisa *
        .replace(/^(\s*)\*\s+/g, '$1• ')
        // Hapus penanda bold/italic (**teks**, *teks*, __teks__)
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/\*([^*]+)\*/g, '$1')
        .replace(/__([^_]+)__/g, '$1')
        // Bersihkan seluruh sisa tanda * atau # yang mungkin tersisa
        .replace(/\*+/g, '')
        .replace(/#/g, '');

      // Rapikan spasi berlebih di akhir baris tanpa merusak indentasi sub-poin
      return l.replace(/\s+$/g, '');
    });

  return cleanedLines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Memastikan teks notula berbentuk tepat satu paragraf narasi tanpa numbering atau bullet points.
 */
export function formatSingleParagraphNoNumberingLocal(text: string): string {
  if (!text) return '';
  const lines = sanitizeKombelMateriText(text)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) =>
      l.replace(/^([0-9]+[.)\-]|[a-zA-Z][.)\-]|[\u2022\u2023\u25E6\u2043\u2219\-\*•])\s*/g, '').trim()
    )
    .filter(Boolean);

  const joined = lines.join(' ');
  return joined
    .replace(/(^|\s)[0-9]+[.)\-]\s*/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Fallback penyusun modul materi 5 bab & notula resmi lokal (tanpa biaya / tanpa server AI).
 */
export function synthesizeKombelMaterialAndNotulaLocal(params: {
  judulInput: string;
  fokus?: string;
  sasaran?: string;
  namaSekolah?: string;
  namaKepsek?: string;
  narasumber?: string;
}): KombelMateriResponse {
  const cleanJudul =
    params.judulInput?.trim() ||
    'Peningkatan Kompetensi Pendidik & Penguatan Komunitas Belajar';
  const cleanSekolah = params.namaSekolah?.trim() || 'Satuan Pendidikan';
  const cleanKepsek = params.namaKepsek?.trim() || 'Kepala Sekolah';
  const cleanNarasumber = params.narasumber?.trim() || 'Tim Penggerak Kombel';
  const cleanSasaran = params.sasaran?.trim() || 'Dewan Guru dan Tenaga Kependidikan';
  const cleanFokus = params.fokus?.trim() || 'Implementasi Kurikulum Merdeka & Praktik Baik';

  const judulResmi = cleanJudul.length > 10 ? cleanJudul : `Pekan Pembinaan: ${cleanJudul}`;
  const deskripsi = `Modul panduan dan materi penguatan kompetensi dalam Komunitas Belajar (Kombel) ${cleanSekolah} berfokus pada ${cleanJudul} guna meningkatkan mutu layanan pembelajaran secara berkelanjutan.`;

  const tujuan = [
    `Memperdalam pemahaman konseptual dan implementatif pendidik mengenai ${cleanJudul}.`,
    `Mengidentifikasi tantangan faktual di kelas dan merumuskan strategi pembelajaran yang adaptif bagi peserta didik.`,
    `Membangun budaya kolaborasi antarguru melalui berbagi praktik baik (best practices) di lingkungan ${cleanSekolah}.`,
    `Menyusun rencana aksi nyata dan tindak lanjut berbasis asesmen diagnostik dan refleksi kelas.`
  ];

  const materiLengkap = `
PANDUAN & MATERI KOMUNITAS BELAJAR (KOMBEL)
${judulResmi.toUpperCase()}
Satuan Pendidikan: ${cleanSekolah}
Narasumber / Fasilitator: ${cleanNarasumber}
Sasaran Peserta: ${cleanSasaran}
Fokus Utama: ${cleanFokus}

BAB I. PENDAHULUAN & URGENSI KEGIATAN
Komunitas Belajar (Kombel) merupakan wadah strategis bagi para pendidik untuk saling belajar, berefleksi, dan berkolaborasi dalam menyelesaikan permasalahan pembelajaran nyata di kelas. Pembahasan mengenai "${judulResmi}" diselenggarakan atas dasar kebutuhan peningkatan kapasitas guru dalam mengadaptasi kurikulum yang berpusat pada peserta didik. Di tengah dinamika transformasi pendidikan saat ini, guru dituntut tidak hanya menguasai konten keilmuan, tetapi juga memiliki kepekaan pedagogis dalam memfasilitasi keragaman gaya belajar, minat, dan kesiapan murid secara inklusif.

BAB II. LANDASAN REGULASI & PRINSIP PEDAGOGIS
1. Regulasi Kurikulum: Permendikbudristek tentang Standar Proses dan Kurikulum Merdeka yang menekankan kemerdekaan berpikir, pembelajaran bermakna, dan iklim sekolah yang aman, inklusif, dan membahagiakan.
2. Prinsip Pembelajaran Berdiferensiasi: Guru memetakan profil belajar siswa berdasarkan kesiapan belajar (readiness), minat (interest), dan profil belajar (learning profile) melalui asesmen awal/diagnostik yang objektif.
3. Pemanfaatan Ekosistem Digital: Mengintegrasikan platform edukasi nasional (PMM, akun Belajar.id) dan perangkat ajar interaktif guna mendukung diversifikasi sumber belajar.

BAB III. POKOK SUBSTANSI & PEMBAHASAN MATERI INTI
1. Pemetaan Kebutuhan Belajar: Melakukan identifikasi kendala siswa secara berkala menggunakan instrumen asesmen formatif sederhana yang langsung dapat ditindaklanjuti.
2. Diferensiasi Konten, Proses, dan Produk:
   • Diferensiasi Konten: Menyediakan bahan belajar berjenjang (visual, audio, kinestetik) agar seluruh siswa dapat mengakses materi sesuai tingkat kemampuannya.
   • Diferensiasi Proses: Menerapkan variasi scaffolding, kerja kelompok berjenjang, dan pendampingan individu untuk kelompok yang membutuhkan bimbingan intensif.
   • Diferensiasi Produk: Memberikan keleluasaan bagi murid untuk mendemonstrasikan pemahaman materi lewat berbagai karya otentik (infografis, presentasi lisan, model fisik, atau portofolio praktik).
3. Pengelolaan Budaya Positif di Kelas: Menumbuhkan kesepakatan kelas bersama, komunikasi asertif, dan disiplin positif yang menumbuhkan motivasi intrinsik anak.

BAB IV. STRATEGI IMPLEMENTASI & AKSI NYATA DI SEKOLAH
Untuk merealisasikan materi pembinaan ini di kelas, setiap pendidik di ${cleanSekolah} diarahkan menerapkan tahapan:
• Perencanaan (Plan): Merevisi modul ajar mingguan dengan menyisipkan rubrik asesmen formatif dan rencana diferensiasi yang terukur.
• Pelaksanaan (Do): Mempraktikkan skenario pembelajaran aktif berbasis inquiry, project-based learning (PjBL), atau problem solving kontekstual.
• Pengamatan & Refleksi (Check/Reflect): Mengobservasi keterlibatan murid dan mencatat umpan balik sebagai bahan perbaikan siklus berikutnya.

BAB V. LEMBAR REFLEKSI & RENCANA TINDAK LANJUT (RTL)
• Refleksi Pribadi Guru: Hal baru apa yang paling mendesak untuk segera diterapkan di kelas saya setelah pembinaan ini?
• Rencana Aksi Kolaboratif: Penjadwalan rekan sejawat (peer observation) untuk saling memberikan umpan balik konstruktif terhadap praktik ajar di kelas.
• Komitmen Diseminasi: Menghasilkan minimal 1 bukti karya aksi nyata yang didokumentasikan dalam portofolio Komunitas Belajar ${cleanSekolah}.
`.trim();

  const pembukaanNotula = `Kegiatan Pekan Pembinaan Rutin dan Komunitas Belajar (Kombel) di lingkungan ${cleanSekolah} dibuka secara khidmat dengan pembacaan doa bersama yang dipimpin oleh pembawa acara. Kepala Sekolah ${cleanSekolah}, ${cleanKepsek}, dalam sambutan pembukaannya menegaskan komitmen seluruh dewan guru untuk senantiasa meningkatkan profesionalisme pendidik dan menyelaraskan iklim pembelajaran kelas dengan tuntutan kurikulum terkini demi mewujudkan ekosistem sekolah yang unggul dan berpihak pada murid.`;

  const isiNotula = formatSingleParagraphNoNumberingLocal(
    `Dalam pemaparan materi pembinaan Komunitas Belajar bertema ${judulResmi}, ${cleanNarasumber} menguraikan secara mendalam urgensi penguatan kompetensi pendidik dalam mengimplementasikan pembelajaran berdiferensiasi dan asesmen diagnostik yang adaptif, dilanjutkan dengan diskusi reflektif antarguru ${cleanSekolah} untuk membedah kendala faktual peserta didik di setiap jenjang kelas serta menyepakati strategi penyusunan modul ajar bermakna, diversifikasi sumber belajar interaktif, dan kolaborasi observasi rekan sejawat guna menjamin peningkatan capaian belajar murid yang berkarakter Profil Pelajar Pancasila secara berkesinambungan.`
  );

  const penutupNotula = `Pertemuan Komunitas Belajar (Kombel) ditutup dengan penegasan komitmen bersama seluruh tenaga pendidik dalam mengimplementasikan Rencana Tindak Lanjut (RTL) di kelas masing-masing, pengumpulan laporan evaluasi pekanan, dan doa syukur atas kelancaran rangkaian diseminasi pembinaan hari ini.`;

  return {
    success: true,
    isFallback: true,
    judulResmi,
    deskripsi,
    tujuan,
    materiLengkap,
    ringkasanMateri: `Materi pembinaan "${judulResmi}" memuat pedoman implementatif diferensiasi pembelajaran, asesmen kontekstual, pemanfaatan ekosistem digital, serta Rencana Tindak Lanjut (RTL) kolaboratif di ${cleanSekolah}.`,
    notula: {
      pembukaan: pembukaanNotula,
      isiMateri: isiNotula,
      penutup: penutupNotula
    }
  };
}

/**
 * Fallback penyusun notula resmi dari teks materi lokal (tanpa biaya / tanpa server AI).
 */
export function synthesizeNotulaFromMaterialLocal(params: {
  materialText: string;
  kegiatan?: string;
  materi?: string;
  namaSekolah?: string;
}): KombelNotulaResponse {
  const substantive = (params.materialText || '')
    .replace(/---\s*HALAMAN\s+\d+\s*---/gi, '')
    .trim();

  if (!substantive || substantive.length < 15) {
    return {
      success: true,
      isFallback: true,
      isEmpty: true,
      pembukaan: '',
      isiMateri: '',
      penutup: '',
      message:
        'Tidak ada materi yang terbaca dari berkas. Kolom Pembukaan, Isi Materi, dan Penutup dikosongkan.'
    };
  }

  const cleanKegiatan =
    params.kegiatan?.trim() || 'Pekan Pembinaan Rutin Pendidik dan Tenaga Kependidikan';
  const cleanMateri =
    params.materi?.trim() || 'Implementasi Kurikulum Merdeka & Penguatan Komunitas Belajar';
  const cleanSekolah = params.namaSekolah?.trim() || 'Satuan Pendidikan';

  const meaningfulLines = substantive
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 5 && !/halaman\s+\d+/i.test(l) && !/^(bku|rkas|sdn|nomor)/i.test(l));

  const keyPoints = meaningfulLines.slice(0, 5);
  const keySubstanceText =
    keyPoints.length > 0
      ? keyPoints
          .map((p) => p.replace(/^[0-9]+[.)\-]\s*/, '').trim())
          .filter(Boolean)
          .join(', ')
      : 'penguatan kompetensi pedagogis, analisis kebutuhan belajar murid, dan penyusunan instrumen evaluasi kontekstual';

  const pembukaan = `Kegiatan ${cleanKegiatan} di lingkungan ${cleanSekolah} dibuka secara resmi dengan pembacaan doa bersama dan pengantar pembinaan dari moderator. Kepala Sekolah dan tim penggerak Komunitas Belajar (Kombel) menegaskan pentingnya refleksi berkala, kolaborasi antarpendidik, dan penyelarasan kurikulum dalam rangka meningkatkan mutu pembelajaran peserta didik secara berkelanjutan.`;

  const isiMateri = formatSingleParagraphNoNumberingLocal(
    `Dalam sesi pemaparan materi mengenai ${cleanMateri}, narasumber menguraikan secara mendalam materi pokok yang mencakup ${keySubstanceText}, yang dilanjutkan dengan diskusi reflektif aktif antarguru untuk memetakan kendala faktual pembelajaran di kelas dan menyepakati penerapan metode ajar yang adaptif, berpusat pada peserta didik, serta berorientasi pada peningkatan capaian belajar di lingkungan ${cleanSekolah}.`
  );

  const penutup = `Pertemuan Komunitas Belajar (Kombel) diakhiri dengan perumusan Rencana Tindak Lanjut (RTL) yang wajib dipraktikkan langsung di kelas oleh seluruh pendidik. Seluruh peserta berkomitmen membawa bukti karya dan refleksi siswa pada agenda pembinaan berikutnya. Kegiatan resmi ditutup dengan doa bersama.`;

  return {
    success: true,
    isFallback: true,
    pembukaan,
    isiMateri,
    penutup
  };
}

/**
 * Mengirim POST JSON ke endpoint API dengan timeout aman dan pengecekan Content-Type JSON
 * agar halaman HTML 404/SPA pada mode deploy statis tidak menyebabkan crash SyntaxError.
 */
export async function postJsonSafely<T = any>(
  url: string,
  payload: unknown,
  timeoutMs: number = 22000
): Promise<{ ok: boolean; data?: T; error?: string; unreachable?: boolean }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal
    });

    const contentType = resp.headers.get('content-type') || '';
    if (!contentType.toLowerCase().includes('application/json')) {
      return {
        ok: false,
        unreachable: true,
        error: `Endpoint ${url} tidak mengembalikan JSON (${resp.status}).`
      };
    }

    const json = (await resp.json()) as T & { error?: string; success?: boolean };
    if (!resp.ok) {
      return {
        ok: false,
        data: json,
        error: json?.error || `Permintaan gagal (${resp.status}).`
      };
    }

    return { ok: true, data: json };
  } catch (err: any) {
    return {
      ok: false,
      unreachable: true,
      error: err?.message || 'Koneksi ke server terputus.'
    };
  } finally {
    clearTimeout(timer);
  }
}

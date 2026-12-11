import React, { useState, useRef, useEffect } from 'react';
import { CalendarRange, Check, ChevronDown, Plus, X, AlertCircle, Loader2 } from 'lucide-react';

interface FiscalYearSwitcherProps {
  activeYear: string;
  availableYears: string[];
  onSelectYear: (year: string) => void;
  onOpenAddYear: () => void;
  readOnly?: boolean;
  variant?: 'header' | 'sidebar';
}

export const FiscalYearSwitcher: React.FC<FiscalYearSwitcherProps> = ({
  activeYear,
  availableYears,
  onSelectYear,
  onOpenAddYear,
  readOnly = false,
  variant = 'header'
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  const sortedYears = [...availableYears].sort((a, b) => Number(b) - Number(a));

  return (
    <div
      ref={containerRef}
      className={`relative ${variant === 'sidebar' ? 'w-full' : 'inline-flex items-center'}`}
    >
      <button
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        aria-expanded={isOpen}
        aria-haspopup="listbox"
        title="Pilih atau tambah Tahun Anggaran (TA)"
        className={`group flex items-center gap-1.5 rounded-lg border transition-colors text-left cursor-pointer ${
          variant === 'sidebar'
            ? 'w-full justify-between px-2.5 py-2 bg-indigo-950/60 hover:bg-indigo-950 border-indigo-700/70 text-indigo-100'
            : 'px-2.5 py-1 bg-indigo-950/70 hover:bg-indigo-900/80 border-indigo-700/80 text-indigo-200'
        }`}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <CalendarRange className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
          <span className="text-xs font-bold font-mono whitespace-nowrap">
            TA {activeYear}
          </span>
        </div>
        <ChevronDown
          className={`w-3.5 h-3.5 text-indigo-300 group-hover:text-white shrink-0 transition-transform ${
            isOpen ? 'rotate-180' : ''
          }`}
        />
      </button>

      {isOpen && (
        <div
          className={`absolute top-full left-0 z-[100] mt-1.5 flex flex-col max-h-[min(65vh,340px)] rounded-xl bg-slate-900 border border-slate-700 shadow-2xl overflow-hidden ${
            variant === 'sidebar' ? 'right-0 w-full' : 'w-60 max-w-[calc(100vw-2rem)]'
          }`}
        >
          <div className="px-3 py-2 border-b border-slate-800 bg-slate-950/60 flex items-center justify-between shrink-0">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
              Tahun Anggaran ({sortedYears.length})
            </span>
          </div>

          <div role="listbox" className="flex-1 min-h-0 overflow-y-auto py-1 divide-y divide-slate-800/60">
            {sortedYears.map((yr) => {
              const isActive = yr === activeYear;
              return (
                <button
                  key={yr}
                  type="button"
                  role="option"
                  aria-selected={isActive}
                  onClick={() => {
                    setIsOpen(false);
                    if (!isActive) {
                      onSelectYear(yr);
                    }
                  }}
                  className={`w-full flex items-center justify-between gap-2 px-3 py-2 text-left transition-colors cursor-pointer ${
                    isActive
                      ? 'bg-indigo-950/70 text-white'
                      : 'text-slate-300 hover:bg-slate-800/80 hover:text-white'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className={`px-1.5 py-0.5 rounded text-[11px] font-mono font-bold ${
                        isActive
                          ? 'bg-indigo-500/30 text-indigo-200 border border-indigo-400/40'
                          : 'bg-slate-800 text-slate-300'
                      }`}
                    >
                      {yr}
                    </span>
                    <span className="text-xs font-medium truncate">
                      Tahun Anggaran {yr}
                    </span>
                  </div>
                  {isActive && <Check className="w-4 h-4 text-emerald-400 shrink-0" />}
                </button>
              );
            })}
          </div>

          {!readOnly && (
            <div className="p-1.5 border-t border-slate-800 bg-slate-950/70 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setIsOpen(false);
                  onOpenAddYear();
                }}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-emerald-400 hover:bg-emerald-500/10 transition-colors cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Tambah Tahun Anggaran</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

interface AddFiscalYearModalProps {
  isOpen: boolean;
  onClose: () => void;
  existingYears: string[];
  activeYear: string;
  schoolName: string;
  onCreateYear: (year: string, copyLeaders: boolean) => Promise<void> | void;
}

export const AddFiscalYearModal: React.FC<AddFiscalYearModalProps> = ({
  isOpen,
  onClose,
  existingYears,
  activeYear,
  schoolName,
  onCreateYear
}) => {
  const [yearInput, setYearInput] = useState<string>('');
  const [copyLeaders, setCopyLeaders] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

  const suggestedYears = ['2024', '2025', '2026', '2027', '2028'].filter(
    (y) => !existingYears.includes(y)
  );

  useEffect(() => {
    if (!isOpen) return;
    setErrorMsg(null);
    setCopyLeaders(true);
    const nextCandidate = suggestedYears[0] || String(Number(activeYear) + 1);
    setYearInput(nextCandidate);
  }, [isOpen, activeYear]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = yearInput.trim();
    if (!/^20\d{2}$/.test(clean)) {
      setErrorMsg('Masukkan tahun anggaran 4 digit yang valid (contoh: 2025, 2026, 2027).');
      return;
    }
    if (existingYears.includes(clean)) {
      setErrorMsg(`Tahun Anggaran ${clean} sudah terdaftar untuk sekolah ini.`);
      return;
    }

    setIsSubmitting(true);
    setErrorMsg(null);
    try {
      await onCreateYear(clean, copyLeaders);
      onClose();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Gagal menambahkan tahun anggaran baru.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4 no-print"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-md bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden">
        <div className="px-5 py-4 bg-slate-900 text-white flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-indigo-500/20 border border-indigo-400/30 text-indigo-300 flex items-center justify-center">
              <CalendarRange className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold">Tambah Tahun Anggaran Baru</h3>
              <p className="text-[11px] text-slate-400 truncate max-w-[260px]">
                {schoolName || 'Sekolah Aktif'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {errorMsg && (
            <div className="flex items-start gap-2 p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">
              Tahun Anggaran (4 Digit)
            </label>
            <input
              type="text"
              inputMode="numeric"
              maxLength={4}
              value={yearInput}
              onChange={(e) => setYearInput(e.target.value.replace(/\D/g, '').slice(0, 4))}
              placeholder="Contoh: 2027"
              className="w-full px-3.5 py-2.5 text-sm font-mono font-bold bg-slate-50 border border-slate-300 rounded-xl focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
              autoFocus
            />

            {suggestedYears.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 mt-2">
                <span className="text-[11px] text-slate-500 mr-1">Pilihan cepat:</span>
                {suggestedYears.map((y) => (
                  <button
                    key={y}
                    type="button"
                    onClick={() => setYearInput(y)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-mono font-semibold border transition-colors cursor-pointer ${
                      yearInput === y
                        ? 'bg-indigo-600 text-white border-indigo-600'
                        : 'bg-slate-100 hover:bg-slate-200 text-slate-700 border-slate-200'
                    }`}
                  >
                    {y}
                  </button>
                ))}
              </div>
            )}
          </div>

          <label className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-50 border border-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={copyLeaders}
              onChange={(e) => setCopyLeaders(e.target.checked)}
              className="mt-0.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
            />
            <div className="text-xs text-slate-700 leading-relaxed">
              <span className="font-semibold block text-slate-900">
                Salin Pejabat Penandatangan &amp; Sumber Dana dari TA {activeYear}
              </span>
              <span className="text-[11px] text-slate-500">
                Data keuangan BKU, RKAS, dan seluruh LPJ/SPJ (ALKEB, ATK, Sapras, Kombel, Eskul) tetap dimulai bersih terpisah tanpa tercampur.
              </span>
            </div>
          </label>

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              disabled={isSubmitting}
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer disabled:opacity-50"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold cursor-pointer disabled:opacity-60"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Menyiapkan...</span>
                </>
              ) : (
                <>
                  <Plus className="w-3.5 h-3.5" />
                  <span>Buat &amp; Buka TA</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

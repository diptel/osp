"use client";
import { useCallback, useEffect, useState } from "react";
import { pb, currentUser } from "@/lib/pocketbase";
import { StampedPhotoSlot, type StampedPhoto } from "@/components/StampedPhotoSlot";
import type { RecordModel } from "pocketbase";

type Fdt = RecordModel & { code: string };
type Fat = RecordModel & { code: string; line: string };
export type RfsStatus = {
  status: string;
  feeder_cores: number;
  fats: { id: string; code: string; ports: number; approved: number; finish_photos: number }[];
  items: { key: string; label: string; done: boolean; detail: string; optional?: boolean }[];
  complete: boolean;
};

/**
 * Foto Finish FDT: core feeder masuk FDT (N slot, N = projects.feeder_cores),
 * foto akhir FDT luar, dan cek redaman 1 port FDT. Semua kamera + GPS.
 * `isAdmin` → boleh atur jumlah core feeder, unggah dari file, hapus.
 */
export function FdtFinishPanel({ projectId, isAdmin = false }: { projectId: string; isAdmin?: boolean }) {
  const [fdt, setFdt] = useState<Fdt | null | undefined>(undefined);
  const [photos, setPhotos] = useState<StampedPhoto[]>([]);
  const [feederCores, setFeederCores] = useState<number>(0);
  const [tolerance, setTolerance] = useState<number>(50);
  const [clusterId, setClusterId] = useState("");
  const [minDbm, setMinDbm] = useState<number | null>(null);
  const [coresInput, setCoresInput] = useState("");
  const [msg, setMsg] = useState("");
  const [fats, setFats] = useState<Fat[]>([]);

  const load = useCallback(() => {
    pb()
      .collection("assets")
      .getFirstListItem<Fdt>(`project = "${projectId}" && (kind = "fdt" || kind = "odc")`)
      .then(setFdt)
      .catch(() => setFdt(null));
    pb()
      .collection("assets")
      .getFullList<Fat>({ filter: `project = "${projectId}" && kind = "fat"`, sort: "line,code" })
      .then(setFats)
      .catch(() => setFats([]));
    pb()
      .collection("photos")
      .getFullList<StampedPhoto>({
        filter: `project = "${projectId}" && (purpose = "fdt_feeder" || purpose = "fdt_finish" || purpose = "fdt_opm" || purpose = "fdt_otdr")`,
        sort: "-created",
      })
      .then(setPhotos)
      .catch(() => setPhotos([]));
    pb()
      .collection("projects")
      .getOne<RecordModel & { feeder_cores?: number; gps_tolerance_m?: number; cluster_id?: string; opm_limit_enabled?: boolean; opm_min_dbm?: number }>(projectId)
      .then((p) => {
        setFeederCores(p.feeder_cores || 0);
        setTolerance(p.gps_tolerance_m || 50);
        setClusterId(p.cluster_id || "");
        setMinDbm(p.opm_limit_enabled ? (p.opm_min_dbm ?? null) : null);
        setCoresInput(p.feeder_cores ? String(p.feeder_cores) : "");
      })
      .catch(() => void 0);
  }, [projectId]);
  useEffect(load, [load]);

  async function saveCores() {
    const n = Math.max(0, Math.floor(Number(coresInput) || 0));
    try {
      await pb().collection("projects").update(projectId, { feeder_cores: n });
      setMsg(`Jumlah core feeder diset ${n}.`);
      load();
    } catch (e) {
      setMsg("Gagal menyimpan: " + (e instanceof Error ? e.message : String(e)));
    }
  }

  // Hapus satu slot core feeder yang kosong: jumlah core dikurangi 1 dan foto
  // dengan nomor di atasnya digeser turun supaya urutan tetap rapat.
  async function removeSlot(n: number) {
    if (!fdt) return;
    try {
      const higher = photos.filter((p) => p.purpose === "fdt_feeder" && p.seq != null && p.seq > n);
      for (const p of higher.sort((a, b) => (a.seq as number) - (b.seq as number))) {
        await pb().collection("photos").update(p.id, { seq: (p.seq as number) - 1 });
      }
      const next = Math.max(0, feederCores - 1);
      await pb().collection("projects").update(projectId, { feeder_cores: next });
      setMsg(`Slot core feeder #${n} dihapus. Jumlah core feeder sekarang ${next}.`);
      load();
    } catch (e) {
      setMsg("Gagal menghapus slot: " + (e instanceof Error ? e.message : String(e)));
    }
  }

  const byPurpose = (purpose: string) => photos.filter((p) => p.purpose === purpose);
  const feederBySeq = new Map<number, StampedPhoto>();
  for (const p of byPurpose("fdt_feeder")) if (p.seq != null && !feederBySeq.has(p.seq)) feederBySeq.set(p.seq, p);
  const fdtFinish = byPurpose("fdt_finish")[0] || null;
  const role = currentUser()?.role;
  const canDelete = isAdmin || role === "qc";

  if (fdt === undefined) return <p className="text-sm text-muted">Memuat...</p>;
  if (fdt === null)
    return <p className="text-sm text-muted">Proyek ini belum punya titik FDT di data aset (impor KMZ dulu).</p>;

  return (
    <div className="flex flex-col gap-4">
      <div className="bg-[#FAFAF8] border border-dashed border-line2 rounded-xl px-3 py-2.5 text-xs">
        <p className="font-semibold">FDT {fdt.code}</p>
        <p className="text-muted mt-0.5">
          {feederCores > 0 ? `${feederCores} core feeder masuk FDT` : "Jumlah core feeder belum diisi admin."}
          {" · "}Foto wajib dari kamera di lokasi; stempel tanggal & koordinat GPS ditempel otomatis ke foto, dan jaraknya
          dicek terhadap titik FDT (batas {tolerance} m). Hanya foto yang valid (✓ hijau) yang dihitung.
          {minDbm != null ? ` Batas redaman proyek: ≥ ${minDbm} dBm.` : ""}
        </p>
        {isAdmin && (
          <div className="flex items-center gap-2 mt-2">
            <label className="text-xs text-muted">Jumlah core feeder</label>
            <input type="number" min={0} value={coresInput} onChange={(e) => setCoresInput(e.target.value)} className="w-20 border border-border rounded-md px-2 py-1 text-sm bg-card" />
            <button onClick={saveCores} className="text-xs font-semibold px-2.5 py-1 rounded-lg bg-ink text-white">
              Simpan
            </button>
            {msg && <span className="text-xs text-subtle">{msg}</span>}
          </div>
        )}
      </div>

      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold">
          1. Core feeder masuk FDT{" "}
          <span className="text-xs font-normal text-muted">
            ({Math.min(feederBySeq.size, feederCores)}/{feederCores || "?"})
          </span>
        </h3>
        {feederCores === 0 && <p className="text-xs text-faint">Minta admin mengisi jumlah core feeder proyek ini.</p>}
        {Array.from({ length: feederCores }, (_, i) => i + 1).map((n) => (
          <div key={n} className="flex flex-col gap-1">
          <StampedPhotoSlot
            projectId={projectId}
            assetId={fdt.id}
            purpose="fdt_feeder"
            seq={n}
            label={`Core feeder #${n}`}
            photo={feederBySeq.get(n) || null}
            allowGallery={isAdmin}
            canDelete={canDelete}
            onChange={load}
            stampTitle={`${clusterId} FDT ${fdt.code}`}
            toleranceM={tolerance}
          />
          {isAdmin && !feederBySeq.get(n) && (
            <button onClick={() => removeSlot(n)} className="self-end text-xs text-warn underline pr-1">
              Hapus slot #{n} (tidak dipakai)
            </button>
          )}
          </div>
        ))}
        {msg && <p className="text-xs text-subtle">{msg}</p>}
      </section>

      <OtdrSection
        fdt={fdt}
        fats={fats}
        photos={byPurpose("fdt_otdr")}
        projectId={projectId}
        isAdmin={isAdmin}
        canDelete={canDelete}
        onChange={load}
        stampTitle={`${clusterId} FDT ${fdt.code}`}
        toleranceM={tolerance}
      />

      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold">3. Foto akhir FDT (luar) + redaman OPM 1 port</h3>
        <p className="text-xs text-faint -mt-1">
          Satu foto: FDT tampak luar (tertutup rapi) dengan layar OPM yang tercolok di salah satu port output ikut terlihat.
          Isi nilai dBm sesuai layar.
        </p>
        <StampedPhotoSlot projectId={projectId} assetId={fdt.id} purpose="fdt_finish" label="FDT luar + OPM 1 port" withDbm photo={fdtFinish} allowGallery={isAdmin} canDelete={canDelete} onChange={load} stampTitle={`${clusterId} FDT ${fdt.code}`} toleranceM={tolerance} minDbm={minDbm} />
      </section>
    </div>
  );
}

const OTDR_STEPS = [
  { t: "Pilih FAT", d: "Colok OTDR ke port output FDT yang menuju FAT yang akan diukur, lalu pilih FAT itu di daftar." },
  { t: "Ukur 2 core", d: "Ukur core 1 lalu core 2 pada 1310 nm. Tunggu hasil tampil penuh di layar sebelum difoto." },
  { t: "Foto layar OTDR", d: "Foto dari kamera aplikasi. Tanggal dan koordinat GPS ditempel otomatis ke foto." },
  { t: "Isi panjang & redaman", d: "Isi panjang (km) dan redaman link (dB) persis seperti layar OTDR." },
];

/** Langkah 2: OTDR dari FDT ke tiap FAT — 2 core per FAT, dikelompokkan per line. */
function OtdrSection({
  fdt,
  fats,
  photos,
  projectId,
  isAdmin,
  canDelete,
  onChange,
  stampTitle,
  toleranceM,
}: {
  fdt: Fdt;
  fats: Fat[];
  photos: StampedPhoto[];
  projectId: string;
  isAdmin: boolean;
  canDelete: boolean;
  onChange: () => void;
  stampTitle: string;
  toleranceM: number;
}) {
  const [step, setStep] = useState(1);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const bySlot = new Map<string, StampedPhoto>();
  for (const p of photos) {
    const k = `${p.fat}:${p.seq}`;
    if (p.fat && !bySlot.has(k)) bySlot.set(k, p);
  }
  const lines = Array.from(new Set(fats.map((f) => f.line || "-"))).sort();
  const total = fats.length * 2;
  const done = fats.reduce((n, f) => n + (bySlot.has(`${f.id}:1`) ? 1 : 0) + (bySlot.has(`${f.id}:2`) ? 1 : 0), 0);
  const SHOWN = 3;

  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">
        2. OTDR core keluar ke FAT <span className="text-xs font-normal text-muted">({done}/{total || "?"})</span>
      </h3>
      <div className="bg-[#F3F4F6] rounded-lg p-1.5 flex flex-col gap-1.5">
        <div className="flex items-center gap-1.5">
          <span className="text-[10px] font-bold tracking-wide px-0.5">LANGKAH</span>
          {OTDR_STEPS.map((_, i) => {
            const n = i + 1;
            const on = n === step;
            const past = n < step;
            return (
              <button
                key={n}
                type="button"
                aria-label={`Langkah ${n}`}
                aria-current={on ? "step" : undefined}
                onClick={() => setStep(n)}
                className={`flex-1 min-h-11 rounded-lg border text-xs font-bold ${on ? "bg-ink text-white border-ink" : past ? "bg-okbg text-ok border-ok" : "bg-card text-subtle border-border"}`}
              >
                {past ? "✓" : n}
              </button>
            );
          })}
        </div>
        <p className="text-xs leading-snug">
          <b>Langkah {step}/4 · {OTDR_STEPS[step - 1].t}.</b> {OTDR_STEPS[step - 1].d}
        </p>
        <div className="flex gap-1.5">
          <button type="button" disabled={step === 1} onClick={() => setStep(step - 1)} className="flex-1 min-h-11 rounded-lg border border-border bg-card text-xs font-semibold disabled:text-faint">
            ‹ Sebelumnya
          </button>
          <button type="button" disabled={step === 4} onClick={() => setStep(step + 1)} className="flex-1 min-h-11 rounded-lg bg-ink text-white text-xs font-semibold disabled:opacity-40">
            {step === 4 ? "Selesai" : "Berikutnya ›"}
          </button>
        </div>
      </div>
      {fats.length === 0 && <p className="text-xs text-faint">Belum ada titik FAT di proyek ini (impor KMZ dulu).</p>}
      {lines.map((ln) => {
        const list = fats.filter((f) => (f.line || "-") === ln);
        const lineDone = list.reduce((n, f) => n + (bySlot.has(`${f.id}:1`) ? 1 : 0) + (bySlot.has(`${f.id}:2`) ? 1 : 0), 0);
        const open = expanded[ln];
        const shown = open ? list : list.slice(0, SHOWN);
        return (
          <div key={ln} className="flex flex-col gap-1.5">
            <div className="flex items-baseline justify-between text-xs">
              <b>Line {ln} <span className="font-normal text-muted">· {list.length} FAT</span></b>
              <span className="text-muted">{lineDone}/{list.length * 2}</span>
            </div>
            <div className="h-1 rounded bg-border">
              <div className="h-1 rounded bg-ok" style={{ width: `${list.length ? (lineDone / (list.length * 2)) * 100 : 0}%` }} />
            </div>
            {shown.map((f) => (
              <div key={f.id} className="border border-border rounded-lg bg-card p-1.5 flex flex-col gap-1">
                <p className="text-xs font-bold">FAT {f.code}</p>
                <div className="grid grid-cols-1 gap-1.5">
                  {[1, 2].map((core) => (
                    <StampedPhotoSlot
                      key={core}
                      projectId={projectId}
                      assetId={fdt.id}
                      fatId={f.id}
                      purpose="fdt_otdr"
                      seq={core}
                      withOtdr
                      compact
                      label={`${f.code} core ${core}`}
                      photo={bySlot.get(`${f.id}:${core}`) || null}
                      allowGallery={isAdmin}
                      canDelete={canDelete}
                      onChange={onChange}
                      stampTitle={stampTitle}
                      toleranceM={toleranceM}
                    />
                  ))}
                </div>
              </div>
            ))}
            {list.length > SHOWN && (
              <button type="button" onClick={() => setExpanded({ ...expanded, [ln]: !open })} className="min-h-11 rounded-lg border border-border bg-card text-xs font-semibold">
                {open ? "Ringkas daftar" : `Tampilkan ${list.length - SHOWN} FAT lagi`}
              </button>
            )}
          </div>
        );
      })}
    </section>
  );
}

/** Checklist kelengkapan Finish RFS + tombol pindah ke tahap ATP. */
export function RfsChecklist({ projectId, canComplete }: { projectId: string; canComplete: boolean }) {
  const [st, setSt] = useState<RfsStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [ask, setAsk] = useState(false);

  const load = useCallback(() => {
    pb()
      .send(`/api/briix/projects/${projectId}/rfs-status`, { method: "GET" })
      .then((r: RfsStatus) => setSt(r))
      .catch(() => setSt(null));
  }, [projectId]);
  useEffect(load, [load]);

  async function complete() {
    setBusy(true);
    setMsg("");
    try {
      const r = (await pb().send(`/api/briix/projects/${projectId}/rfs-complete`, { method: "POST" })) as { status: string; changed: boolean };
      setMsg(r.changed ? "Proyek masuk tahap ATP. Unduh Form ATP di menu Laporan untuk mendampingi pengecekan." : `Status proyek sudah ${r.status}.`);
      setAsk(false);
      load();
    } catch (e) {
      setMsg("Gagal: " + (e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  }

  if (!st) return null;
  const alreadyAtp = ["atp", "revisi_atp", "lunas", "selesai"].includes(st.status);
  return (
    <div className="bg-card border border-border rounded-xl p-3 flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <p className="text-sm font-semibold">Checklist Finish RFS</p>
        <span className={`text-xs font-semibold px-2 py-0.5 rounded-md ${st.complete ? "bg-okbg text-ok" : "bg-[#EEF0F2] text-subtle"}`}>
          {alreadyAtp ? `Tahap ${st.status.toUpperCase()}` : st.complete ? "Lengkap" : `${st.items.filter((i) => i.done).length}/${st.items.length}`}
        </span>
      </div>
      <ul className="flex flex-col gap-1">
        {st.items.map((i) => (
          <li key={i.key} className="flex items-start gap-2 text-xs">
            <span className={`mt-0.5 ${i.done ? "text-ok" : "text-faint"}`}>{i.done ? "✓" : "○"}</span>
            <span className="flex-1">
              {i.label}
              {i.optional ? " (opsional)" : ""} <span className="text-faint">· {i.detail}</span>
            </span>
          </li>
        ))}
      </ul>
      {!alreadyAtp && st.complete && canComplete && (
        ask ? (
          <div className="flex items-center gap-2 text-xs">
            <span>Pindahkan proyek ke tahap ATP?</span>
            <button onClick={complete} disabled={busy} className="font-semibold px-2.5 py-1.5 rounded-lg bg-ink text-white disabled:opacity-50">
              {busy ? "Memproses..." : "Ya, lanjut ke ATP"}
            </button>
            <button onClick={() => setAsk(false)} className="text-subtle">Batal</button>
          </div>
        ) : (
          <button onClick={() => setAsk(true)} className="self-start text-xs font-semibold px-3 py-2 rounded-lg bg-ok text-white">
            ✓ Finish RFS lengkap — lanjut ke tahap ATP
          </button>
        )
      )}
      {!alreadyAtp && st.complete && !canComplete && (
        <p className="text-xs text-muted">Lengkap — admin/surveyor dapat memindahkan proyek ke tahap ATP.</p>
      )}
      {msg && <p className="text-xs text-subtle">{msg}</p>}
    </div>
  );
}

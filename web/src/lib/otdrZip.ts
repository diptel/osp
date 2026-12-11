// Laporan ZIP foto OTDR core keluar ke FAT (dibuat di server Node).
//   OTDR_<cluster>/Line A/<kode FAT>_core1.jpg, _core2.jpg, ...
//   OTDR_<cluster>/Line B/...
//   OTDR_<cluster>/rekap_otdr.csv  (FAT, core, panjang, redaman, jam foto)
import JSZip from "jszip";
import type { pb } from "@/lib/pocketbase";
import type { RecordModel } from "pocketbase";

type PbClient = ReturnType<typeof pb>;
type Fat = RecordModel & { code: string; line?: string };
type OtdrPhoto = RecordModel & {
  file: string; fat?: string; seq?: number; length_km?: number; loss_db?: number;
  taken_at?: string; far?: boolean; source?: string; place?: string;
};

const safe = (s: string) => s.replace(/[\\/:*?"<>|\r\n]+/g, "_").trim() || "x";
const csvCell = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;

export async function buildOtdrZip(projectId: string, client: PbClient, authToken: string) {
  const project = await client.collection("projects").getOne<RecordModel & { cluster_id?: string; cluster_name?: string }>(projectId);
  const clusterName = project.cluster_name || project.cluster_id || projectId;
  const fats = await client.collection("assets").getFullList<Fat>({ filter: `project = "${projectId}" && kind = "fat"`, sort: "line,code" });
  const photos = await client.collection("photos").getFullList<OtdrPhoto>({ filter: `project = "${projectId}" && purpose = "fdt_otdr"`, sort: "-created" });

  // foto terbaru per (FAT, core)
  const latest = new Map<string, OtdrPhoto>();
  for (const p of photos) {
    const k = `${p.fat}:${p.seq}`;
    if (p.fat && (p.seq === 1 || p.seq === 2) && !latest.has(k)) latest.set(k, p);
  }
  const zip = new JSZip();
  const root = zip.folder(safe(`OTDR_${project.cluster_id || clusterName}`))!;
  const rows: string[] = [["Line", "FAT", "Core", "Nama file", "Panjang (km)", "Redaman (dB)", "Jam foto", "Lokasi", "Valid GPS"].map(csvCell).join(",")];
  let count = 0;
  for (const f of fats) {
    const line = f.line || "-";
    for (const core of [1, 2]) {
      const p = latest.get(`${f.id}:${core}`);
      if (!p) continue;
      const name = `${safe(f.code)}_core${core}.jpg`;
      const res = await fetch(client.files.getURL(p, p.file), { headers: { Authorization: authToken } });
      if (!res.ok) throw new Error(`Gagal mengambil foto ${name} (status ${res.status}).`);
      root.folder(`Line ${safe(line)}`)!.file(name, new Uint8Array(await res.arrayBuffer()));
      count++;
      rows.push([
        line, f.code, core, name, p.length_km ?? "", p.loss_db ?? "",
        p.taken_at ? new Date(p.taken_at).toLocaleString("id-ID", { timeZone: "Asia/Jakarta" }) : "",
        p.place || "", p.source === "gallery" || !p.far ? "ya" : "tidak (jauh dari FDT)",
      ].map(csvCell).join(","));
    }
  }
  root.file("rekap_otdr.csv", "﻿" + rows.join("\r\n"));
  const bytes = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE", compressionOptions: { level: 1 } });
  return { bytes, count, clusterName };
}
